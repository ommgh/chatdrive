// End-to-end upload check against a running API (wrangler dev or the deployed Worker) and real R2:
// engine addBlobItem → push → presign → PUT bytes to R2 → complete → signed read URL → GET bytes.
//   E2E_API_URL=https://chatdrive-api.om-67b.workers.dev bun test/helpers/e2e-blobs.ts
// Uses the throwaway user from .env.test.local; deletes its rows and the R2 object afterwards.
// Never prints tokens or passwords.
import { createClient, sha256Hex, type BlobUrlResponse, type CompleteResponse, type PresignResponse } from "@chatdrive/core";
import { bunDb } from "../../../../packages/core/test/helpers/bun-sqlite";
import { cleanupUsers } from "./db";
import { devVars, testVars } from "./env";

const API = process.env.E2E_API_URL ?? "http://localhost:8787";
const AUTH = devVars.NEON_AUTH_URL;
if (!AUTH || !testVars.E2E_SYNC_EMAIL || !testVars.E2E_SYNC_PASSWORD || !devVars.DATABASE_URL) {
  throw new Error("needs NEON_AUTH_URL + DATABASE_URL (.dev.vars) and E2E_SYNC_EMAIL/PASSWORD (.env.test.local)");
}

const signIn = await fetch(`${AUTH}/sign-in/email`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Origin: "http://localhost" },
  body: JSON.stringify({ email: testVars.E2E_SYNC_EMAIL, password: testVars.E2E_SYNC_PASSWORD }),
});
if (!signIn.ok) throw new Error(`sign-in failed: ${signIn.status}`);
const cookie = signIn.headers
  .getSetCookie()
  .map((c) => c.split(";")[0]!)
  .find((c) => c.includes("neon-auth.session_token="));
if (!cookie) throw new Error("no session cookie");
const tokenRes = await fetch(`${AUTH}/token`, { headers: { Cookie: cookie } });
const { token } = (await tokenRes.json()) as { token?: string };
if (!token) throw new Error(`GET /token failed: ${tokenRes.status}`);
const userId = JSON.parse(atob(token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))).sub as string;
console.log("signed in; real JWT for sub", userId);

function check(cond: unknown, what: string): void {
  if (!cond) throw new Error(`check failed: ${what}`);
  console.log(`  ok: ${what}`);
}
async function api<T>(path: string, body?: unknown): Promise<{ status: number; json: T }> {
  const r = await fetch(`${API}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, json: (await r.json()) as T };
}

await cleanupUsers([userId], devVars.DATABASE_URL);
const client = createClient({ db: bunDb(), userId, deviceName: "e2e-blobs", api: { baseUrl: API, getToken: async () => token } });
await client.start();

let r2Key: string | null = null;
try {
  const bytes = new TextEncoder().encode(`chat drive e2e upload ${crypto.randomUUID()}\n`);
  const sha = sha256Hex(bytes);
  const chat = await client.createChat({ title: "e2e blobs" });
  const { blob } = await client.addBlobItem({ chatId: chat.id, kind: "file", sha256: sha, mime: "text/plain", size: bytes.length, filename: "e2e.txt" });
  await client.syncNow();
  check((await client.getStatus()).pending === 0, "blob + item pushed");

  const presign = await api<PresignResponse>("/v1/blobs/presign", { blob_id: blob.id, variant: "original", mime: "text/plain", size: bytes.length });
  check(presign.status === 200 && presign.json.status === "upload", "presign returns a single PUT url");
  if (presign.json.status !== "upload") throw new Error("unexpected presign");
  const put = await fetch(presign.json.url, { method: "PUT", headers: presign.json.headers, body: bytes });
  check(put.ok, `PUT to R2 (${put.status})`);

  const complete = await api<CompleteResponse>(`/v1/blobs/${blob.id}/complete`, { variant: "original" });
  check(complete.status === 200 && complete.json.blob.status === "ready", "complete → ready");
  r2Key = complete.json.blob.r2_key;

  const again = await api<PresignResponse>("/v1/blobs/presign", { blob_id: blob.id, variant: "original", mime: "text/plain", size: bytes.length });
  check(again.json.status === "exists", "second presign says exists (dedupe)");

  const url = await api<BlobUrlResponse>(`/v1/blobs/${blob.id}/url`);
  check(url.status === 200 && url.json.url, "signed read url");
  const got = new Uint8Array(await (await fetch(url.json.url)).arrayBuffer());
  check(sha256Hex(got) === sha, "downloaded bytes match the sha256");

  await client.syncNow();
  const local = await client.getBlob(blob.id);
  check(local?.status === "ready", "pull brings status ready to the device");
  console.log("E2E BLOBS OK");
} finally {
  await client.stop();
  await cleanupUsers([userId], devVars.DATABASE_URL);
  console.log("cleaned up rows for", userId);
  if (r2Key) {
    const del = Bun.spawnSync(["bunx", "wrangler", "r2", "object", "delete", `chatdrive/${r2Key}`, "--remote"], { stdout: "ignore", stderr: "ignore" });
    console.log(del.exitCode === 0 ? "deleted R2 object" : `could not delete R2 object ${r2Key}`);
  }
}
