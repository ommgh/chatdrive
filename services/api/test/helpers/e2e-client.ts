// End-to-end check of the client sync engine (@chatdrive/core createClient) against the real API:
//   1. cd services/api && bunx wrangler dev --port 8787   (uses .dev.vars → Neon MAIN + real Neon Auth)
//   2. bun test/helpers/e2e-client.ts
// Needs E2E_SYNC_EMAIL / E2E_SYNC_PASSWORD (a throwaway Neon Auth user) in .env.test.local.
// Two engines on bun:sqlite, signed in as that user: create a chat, send text, send a URL (the link
// preview arrives through unfurl → poke → pull), converge through WebSocket pokes only, delete.
// Deletes every row of that user afterwards. Never prints tokens or passwords.
import { createClient, type ChatDriveClient } from "@chatdrive/core";
import { bunDb } from "../../../../packages/core/test/helpers/bun-sqlite";
import { cleanupUsers } from "./db";
import { devVars, testVars } from "./env";

const AUTH = devVars.NEON_AUTH_URL;
const API = process.env.E2E_API_URL ?? "http://localhost:8787";
if (!AUTH || !testVars.E2E_SYNC_EMAIL || !testVars.E2E_SYNC_PASSWORD || !devVars.DATABASE_URL) {
  throw new Error("needs NEON_AUTH_URL + DATABASE_URL (.dev.vars) and E2E_SYNC_EMAIL/PASSWORD (.env.test.local)");
}

const signIn = await fetch(`${AUTH}/sign-in/email`, {
  method: "POST",
  headers: { "Content-Type": "application/json", Origin: "http://localhost:8081" },
  body: JSON.stringify({ email: testVars.E2E_SYNC_EMAIL, password: testVars.E2E_SYNC_PASSWORD }),
});
if (!signIn.ok) throw new Error(`sign-in failed: ${signIn.status}`);
const cookie = signIn.headers
  .getSetCookie()
  .map((c) => c.split(";")[0]!)
  .find((c) => c.includes("neon-auth.session_token="));
if (!cookie) throw new Error("sign-in returned no session cookie");

let jwt: { token: string; exp: number } | null = null;
async function getToken(): Promise<string> {
  if (jwt && jwt.exp - 60 > Date.now() / 1000) return jwt.token;
  const r = await fetch(`${AUTH}/token`, { headers: { Cookie: cookie! } });
  const { token } = (await r.json()) as { token?: string };
  if (!r.ok || !token) throw new Error(`GET /token failed: ${r.status}`);
  const payload = JSON.parse(atob(token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))) as { sub: string; exp: number };
  jwt = { token, exp: payload.exp };
  return token;
}
await getToken();
const userId = JSON.parse(atob(jwt!.token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))).sub as string;
console.log("signed in; real JWT for sub", userId);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond: () => boolean | Promise<boolean>, what: string, timeout = 20_000): Promise<number> {
  const start = Date.now();
  while (!(await cond())) {
    if (Date.now() - start > timeout) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
  const ms = Date.now() - start;
  console.log(`  ok: ${what} (${ms} ms)`);
  return ms;
}
function check(cond: unknown, what: string): void {
  if (!cond) throw new Error(`check failed: ${what}`);
  console.log(`  ok: ${what}`);
}

const errors: Array<{ device: string; error: unknown }> = [];
function engine(deviceName: string): ChatDriveClient {
  return createClient({
    db: bunDb(),
    userId,
    deviceName,
    onError: (error) => errors.push({ device: deviceName, error }),
    api: { baseUrl: API, getToken },
  });
}

// Start from an empty dataset for this throwaway user.
await cleanupUsers([userId], devVars.DATABASE_URL);
const a = engine("e2e-a");
const b = engine("e2e-b");
try {
  await a.start();
  await b.start();
  await waitFor(() => a.getStatus().connected && b.getStatus().connected, "both WebSockets open");

  console.log("create chat + text on a; b converges through the poke only");
  const chat = await a.createChat({ title: "E2E chat", emoji: "🧪" });
  const text = await a.sendText(chat.id, "  hello from e2e  ");
  await waitFor(async () => (await b.getItem(text.id))?.text === "hello from e2e", "b sees the text");
  const bChat = await b.getChat(chat.id);
  check(bChat?.title === "E2E chat" && bChat.emoji === "🧪" && bChat.version > 0, "b has the chat with a server version");
  const bText = (await b.getItem(text.id))!;
  check(bText.device_id === "e2e-a" && bText.user_id === userId, "device_id = deviceName, user_id = sub");
  check(a.getStatus().pending === 0, "a's outbox drained");

  console.log("send a URL; the preview arrives through unfurl → poke → pull");
  const link = await a.sendText(chat.id, "https://example.com/");
  check(link.kind === "link" && link.text === null && link.meta?.url === "https://example.com/", "URL-only message: kind link, text null, meta.url");
  await waitFor(async () => typeof (await a.getItem(link.id))?.meta?.title === "string", "a gets the link preview", 30_000);
  await waitFor(async () => typeof (await b.getItem(link.id))?.meta?.title === "string", "b gets the link preview");
  const aLink = (await a.getItem(link.id))!;
  console.log("  preview meta:", JSON.stringify(aLink.meta));
  check(aLink.meta?.url === "https://example.com/", "meta.url kept after the server merge");

  console.log("edit on b; a converges");
  await b.updateItem(link.id, { starred: true });
  await b.updateChat(chat.id, { title: "E2E renamed", pinned: true });
  await waitFor(async () => (await a.getItem(link.id))?.starred === true, "a sees the star");
  await waitFor(async () => (await a.getChat(chat.id))?.title === "E2E renamed", "a sees the rename");
  check(typeof (await a.getItem(link.id))?.meta?.title === "string", "starring kept the preview");
  check((await a.search("hello")).some((r) => r.item.id === text.id), "local FTS finds the text");

  console.log("delete on a; b converges");
  await a.deleteItem(text.id);
  await waitFor(async () => (await b.getItem(text.id)) === null, "b sees the item delete");
  await a.deleteChat(chat.id);
  await waitFor(async () => !(await b.listChats()).some((c) => c.id === chat.id), "b sees the chat delete");

  await a.syncNow();
  await b.syncNow();
  check(a.getStatus().pending === 0 && b.getStatus().pending === 0, "both outboxes empty");
  check(a.getStatus().error === null && b.getStatus().error === null, "no sync error in status");
  if (errors.length) {
    for (const e of errors) console.log("  engine error on", e.device, String((e.error as Error)?.message ?? e.error));
    throw new Error(`${errors.length} engine error(s)`);
  }
  console.log("E2E OK");
} finally {
  a.stop();
  b.stop();
  await cleanupUsers([userId], devVars.DATABASE_URL);
  console.log("cleaned up rows for", userId);
}
