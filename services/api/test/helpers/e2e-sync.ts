// End-to-end check against `bunx wrangler dev --port 8787` (Neon main + real Neon Auth):
// bun test/helpers/e2e-sync.ts. Needs E2E_SYNC_EMAIL / E2E_SYNC_PASSWORD in .env.test.local.
// Signs in, gets a real JWT, opens the poke WebSocket, pushes, waits for the poke, pulls, then
// deletes the rows it wrote.
import { uuidv7 } from "@chatdrive/core";
import { devVars, testVars } from "./env";
import { cleanupUsers } from "./db";
const base = devVars.NEON_AUTH_URL!;
const api = "http://localhost:8787";
const r = await fetch(`${base}/sign-in/email`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: testVars.E2E_SYNC_EMAIL, password: testVars.E2E_SYNC_PASSWORD }) });
const cookie = r.headers.getSetCookie()[0]!.split(";")[0]!;
const { token: jwt } = await (await fetch(`${base}/token`, { headers: { Cookie: cookie } })).json() as any;
const sub = JSON.parse(atob(jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).sub;
console.log("got real JWT, sub", sub);
try {
  // 401s
  console.log("push without token:", (await fetch(`${api}/v1/sync/push`, { method: "POST", body: "{}" })).status);
  console.log("ws without token:", (await fetch(`${api}/v1/sync/ws`, { headers: { Upgrade: "websocket" } })).status);

  const messages: string[] = [];
  const ws = new WebSocket(`ws://localhost:8787/v1/sync/ws`, ["chatdrive", jwt]);
  await new Promise<void>((res, rej) => { ws.onopen = () => res(); ws.onerror = (e) => rej(new Error("ws error")); setTimeout(() => rej(new Error("ws open timeout")), 10000); });
  console.log("ws open, negotiated protocol:", JSON.stringify(ws.protocol));
  ws.onmessage = (e) => messages.push(String(e.data));
  ws.send("ping");
  await Bun.sleep(500);
  console.log("after ping:", messages);

  const client_id = `e2e_${crypto.randomUUID()}`;
  const chatId = uuidv7(), itemId = uuidv7();
  const auth = { Authorization: `Bearer ${jwt}`, "Content-Type": "application/json" };
  let t = performance.now();
  const push = await fetch(`${api}/v1/sync/push`, { method: "POST", headers: auth, body: JSON.stringify({ client_id, mutations: [
    { id: 1, table: "chats", op: "insert", row_id: chatId, data: { title: "E2E", sort_key: "a0" } },
    { id: 2, table: "items", op: "insert", row_id: itemId, data: { chat_id: chatId, kind: "text", text: "hello from e2e" } },
  ] }) });
  console.log("push", push.status, await push.text(), Math.round(performance.now() - t), "ms");
  const deadline = Date.now() + 5000;
  while (!messages.some((m) => m.includes("poke")) && Date.now() < deadline) await Bun.sleep(50);
  console.log("ws messages:", messages);
  t = performance.now();
  const pull = await fetch(`${api}/v1/sync/pull`, { method: "POST", headers: auth, body: JSON.stringify({ client_id, cursor: 0 }) });
  const pj: any = await pull.json();
  console.log("pull", pull.status, Math.round(performance.now() - t), "ms", JSON.stringify({ cursor: pj.cursor, last_mutation_id: pj.last_mutation_id, more: pj.more, chats: pj.chats.map((c: any) => c.title), items: pj.items.map((i: any) => i.text) }));
  const poke = JSON.parse(messages.find((m) => m.includes("poke"))!);
  console.log("poke version == pull cursor:", poke.version === pj.cursor);
  ws.close(1000, "done");
  await Bun.sleep(300);
} finally {
  await cleanupUsers([sub], devVars.DATABASE_URL!);
  console.log("cleaned up rows for", sub);
}
