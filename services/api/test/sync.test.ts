import { blobIdFor, blobR2Key, uuidv7, type Mutation, type PullResponse } from "@chatdrive/core";
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Pool } from "@neondatabase/serverless";
import { withTransaction } from "../src/db";
import { applyPush, parsePushRequest } from "../src/sync/push";
import { app, makeTestEnv, postAs, type Poke } from "./helpers/app";
import { cleanupUsers, sql, testDbEnv, testUserId } from "./helpers/db";
import { testDatabaseUrl } from "./helpers/env";
import { signTestToken, useTestJwks } from "./helpers/jwt";

// Runs against the Neon "test" branch (TEST_DATABASE_URL in .env.test.local).
// Every test uses fresh `test_<uuid>` users, deleted in afterAll.

setDefaultTimeout(60_000);

const users: string[] = [];
function newUser(): string {
  const u = testUserId();
  users.push(u);
  return u;
}
const clientId = () => `client_${crypto.randomUUID()}`;

beforeAll(() => useTestJwks());
afterAll(async () => {
  await cleanupUsers(users);
});

const pokes: Poke[] = [];
const env = makeTestEnv(pokes);

let nextMutation = new Map<string, number>();
function mut(client: string, table: Mutation["table"], op: Mutation["op"], row_id: string, data: object): Mutation {
  const id = (nextMutation.get(client) ?? 0) + 1;
  nextMutation.set(client, id);
  return { id, table, op, row_id, data: data as Record<string, unknown> };
}
const chatData = (title = "Notes") => ({ title, emoji: "📝", color: null, pinned: false, sort_key: "a0" });
const sha = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");

async function push(user: string, client: string, mutations: Mutation[]) {
  return postAs<{ last_mutation_id: number; code?: string }>(env, user, "/v1/sync/push", { client_id: client, mutations });
}
async function pull(user: string, client: string, cursor = 0, limit?: number) {
  return postAs<PullResponse & { code?: string }>(env, user, "/v1/sync/pull", { client_id: client, cursor, limit });
}
async function pullAll(user: string, client: string, limit?: number) {
  const out: PullResponse = { cursor: 0, last_mutation_id: 0, chats: [], items: [], blobs: [], more: true };
  while (out.more) {
    const r = await pull(user, client, out.cursor, limit);
    expect(r.status).toBe(200);
    out.chats.push(...r.body.chats);
    out.items.push(...r.body.items);
    out.blobs.push(...r.body.blobs);
    out.cursor = r.body.cursor;
    out.more = r.body.more;
    out.last_mutation_id = r.body.last_mutation_id;
  }
  return out;
}

describe("auth", () => {
  test("rejects missing and invalid tokens", async () => {
    const r1 = await app.request("/v1/sync/pull", { method: "POST", body: "{}" }, env);
    expect(r1.status).toBe(401);
    const r2 = await app.request(
      "/v1/sync/pull",
      { method: "POST", headers: { Authorization: "Bearer nope" }, body: "{}" },
      env,
    );
    expect(r2.status).toBe(401);
    const expired = await signTestToken(newUser(), "-1h");
    const r3 = await app.request(
      "/v1/sync/pull",
      { method: "POST", headers: { Authorization: `Bearer ${expired}` }, body: "{}" },
      env,
    );
    expect(r3.status).toBe(401);
  });

  test("rejects malformed bodies with 400", async () => {
    const u = newUser();
    expect((await postAs(env, u, "/v1/sync/push", { client_id: "", mutations: [] })).status).toBe(400);
    expect((await postAs(env, u, "/v1/sync/pull", { client_id: "c", cursor: -1 })).status).toBe(400);
    const dup = await postAs(env, u, "/v1/sync/push", {
      client_id: "c",
      mutations: [
        { id: 2, table: "chats", op: "insert", row_id: uuidv7(), data: {} },
        { id: 1, table: "chats", op: "insert", row_id: uuidv7(), data: {} },
      ],
    });
    expect(dup.status).toBe(400);
  });
});

describe("push", () => {
  test("inserts rows, pokes, and pull returns them in core shapes", async () => {
    const u = newUser();
    const c = clientId();
    const chatId = uuidv7();
    const itemId = uuidv7();
    const before = pokes.length;
    const r = await push(u, c, [
      mut(c, "chats", "insert", chatId, chatData()),
      mut(c, "items", "insert", itemId, {
        chat_id: chatId,
        kind: "text",
        text: "hello",
        meta: { filename: "x.txt" },
        starred: true,
        device_id: "laptop",
        created_at: "2026-12-01T10:00:00.000Z",
      }),
    ]);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ last_mutation_id: 2 });
    expect(pokes.length).toBe(before + 1);
    expect(pokes.at(-1)!.userId).toBe(u);

    const p = await pull(u, c);
    expect(p.status).toBe(200);
    expect(p.body.last_mutation_id).toBe(2);
    expect(p.body.more).toBe(false);
    expect(p.body.chats).toHaveLength(1);
    expect(p.body.items).toHaveLength(1);
    expect(pokes.at(-1)!.version).toBe(p.body.cursor);
    const chat = p.body.chats[0]!;
    expect(chat).toMatchObject({ id: chatId, user_id: u, title: "Notes", emoji: "📝", color: null, pinned: false, deleted_at: null });
    expect(typeof chat.version).toBe("number");
    expect(chat.created_at).toMatch(/^\d{4}-\d\d-\d\dT.*Z$/);
    const item = p.body.items[0]!;
    expect(Object.keys(item).sort()).toEqual(
      ["blob_id", "chat_id", "created_at", "deleted_at", "device_id", "id", "kind", "meta", "reply_to_id", "starred", "text", "updated_at", "user_id", "version"].sort(),
    );
    expect(item).toMatchObject({ chat_id: chatId, kind: "text", text: "hello", meta: { filename: "x.txt" }, starred: true, device_id: "laptop", created_at: "2026-12-01T10:00:00.000Z" });
    expect(item.version).toBeGreaterThan(chat.version);
    expect(p.body.cursor).toBe(item.version);
  });

  test("retries are idempotent", async () => {
    const u = newUser();
    const c = clientId();
    const chatId = uuidv7();
    const batch = [mut(c, "chats", "insert", chatId, chatData()), mut(c, "chats", "update", chatId, { title: "Renamed" })];
    expect((await push(u, c, batch)).body.last_mutation_id).toBe(2);
    const before = pokes.length;
    // Same batch again (e.g. the response was lost), plus a later update the server hasn't seen.
    const again = await push(u, c, [...batch, mut(c, "chats", "update", chatId, { pinned: true })]);
    expect(again.status).toBe(200);
    expect(again.body.last_mutation_id).toBe(3);
    // Exactly the same batch a third time: nothing changes, no poke.
    const pokesAfterSecond = pokes.length;
    expect(pokesAfterSecond).toBe(before + 1);
    const third = await push(u, c, batch);
    expect(third.body.last_mutation_id).toBe(3);
    expect(pokes.length).toBe(pokesAfterSecond);
    const rows = await sql("select title, pinned from chats where user_id = $1", [u]);
    expect(rows).toEqual([{ title: "Renamed", pinned: true }]);
  });

  test("a gap returns 409 mutation_gap with last_mutation_id", async () => {
    const u = newUser();
    const c = clientId();
    const fresh = await push(u, c, [{ id: 2, table: "chats", op: "insert", row_id: uuidv7(), data: chatData() }]);
    expect(fresh.status).toBe(409);
    expect(fresh.body).toMatchObject({ code: "mutation_gap", last_mutation_id: 0 });

    await push(u, c, [{ id: 1, table: "chats", op: "insert", row_id: uuidv7(), data: chatData() }]);
    const gap = await push(u, c, [
      { id: 2, table: "chats", op: "insert", row_id: uuidv7(), data: chatData() },
      { id: 4, table: "chats", op: "insert", row_id: uuidv7(), data: chatData() },
    ]);
    expect(gap.status).toBe(409);
    expect(gap.body).toMatchObject({ code: "mutation_gap", last_mutation_id: 1 });
    // Nothing from the rejected batch was applied.
    expect(await sql("select id from chats where user_id = $1", [u])).toHaveLength(1);
  });

  test("a client id owned by another user returns 403", async () => {
    const a = newUser();
    const b = newUser();
    const c = clientId();
    expect((await push(a, c, [{ id: 1, table: "chats", op: "insert", row_id: uuidv7(), data: chatData() }])).status).toBe(200);
    const r = await push(b, c, [{ id: 2, table: "chats", op: "insert", row_id: uuidv7(), data: chatData() }]);
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("client_user_mismatch");
    // Pull with someone else's client id: no leak of their last_mutation_id.
    expect((await pull(b, c)).body.last_mutation_id).toBe(0);
  });

  test("server-owned and unknown columns are ignored", async () => {
    const u = newUser();
    const other = newUser();
    const c = clientId();
    const chatId = uuidv7();
    const itemId = uuidv7();
    const hash = sha(`allowlist-${u}`);
    const blobId = blobIdFor(u, hash);
    const r = await push(u, c, [
      mut(c, "chats", "insert", chatId, { ...chatData(), user_id: other, version: 999_999, updated_at: "2001-01-01T00:00:00Z", bogus: 1 }),
      mut(c, "blobs", "insert", blobId, { sha256: hash, mime: "image/png", size: 10, r2_key: "evil", status: "ready", thumb_r2_key: "evil" }),
      mut(c, "items", "insert", itemId, { chat_id: chatId, kind: "text", text: "x", meta: { url: "https://example.com" } }),
      mut(c, "items", "update", itemId, { meta: { url: "https://evil.example" }, user_id: other, kind: "link", text: "y" }),
      mut(c, "chats", "update", chatId, { user_id: other, version: 1 }),
      mut(c, "blobs", "update", blobId, { status: "ready", r2_key: "evil", width: 64, height: 32 }),
    ]);
    expect(r.body.last_mutation_id).toBe(6);
    const [chat] = await sql<any>("select user_id, version, updated_at from chats where id = $1", [chatId]);
    expect(chat.user_id).toBe(u);
    expect(Number(chat.version)).toBeLessThan(999_999);
    expect(new Date(chat.updated_at).getFullYear()).toBeGreaterThan(2001);
    const [item] = await sql<any>("select user_id, kind, text, meta from items where id = $1", [itemId]);
    expect(item).toEqual({ user_id: u, kind: "text", text: "y", meta: { url: "https://example.com" } });
    const [blob] = await sql<any>("select r2_key, status, thumb_r2_key, width, height from blobs where id = $1", [blobId]);
    expect(blob).toEqual({ r2_key: blobR2Key(u, hash), status: "pending", thumb_r2_key: null, width: 64, height: 32 });
    expect(await sql("select 1 from chats where user_id = $1", [other])).toHaveLength(0);
  });

  test("rows owned by another user can't be referenced or changed", async () => {
    const a = newUser();
    const b = newUser();
    const ca = clientId();
    const cb = clientId();
    const chatA = uuidv7();
    const chatB = uuidv7();
    const itemA = uuidv7();
    const hash = sha(`own-${a}`);
    const blobA = blobIdFor(a, hash);
    await push(a, ca, [
      mut(ca, "chats", "insert", chatA, chatData("A")),
      mut(ca, "blobs", "insert", blobA, { sha256: hash, mime: "text/plain", size: 1 }),
      mut(ca, "items", "insert", itemA, { chat_id: chatA, kind: "text", text: "a" }),
    ]);
    const itemB = uuidv7();
    const r = await push(b, cb, [
      mut(cb, "items", "insert", uuidv7(), { chat_id: chatA, kind: "text", text: "into A's chat" }),
      mut(cb, "chats", "insert", chatB, chatData("B")),
      mut(cb, "items", "insert", uuidv7(), { chat_id: chatB, kind: "file", blob_id: blobA }),
      mut(cb, "items", "insert", uuidv7(), { chat_id: chatB, kind: "text", text: "re", reply_to_id: itemA }),
      mut(cb, "items", "insert", itemB, { chat_id: chatB, kind: "text", text: "mine" }),
      mut(cb, "items", "update", itemB, { chat_id: chatA }),
      mut(cb, "chats", "update", chatA, { title: "hijacked" }),
      mut(cb, "items", "update", itemA, { text: "hijacked", deleted_at: new Date().toISOString() }),
      // Same id as A's chat: insert is ignored (on conflict do nothing), not taken over.
      mut(cb, "chats", "insert", chatA, chatData("dup")),
    ]);
    expect(r.status).toBe(200);
    expect(r.body.last_mutation_id).toBe(9); // invalid ones still count
    const bItems = await sql<any>("select id, chat_id from items where user_id = $1", [b]);
    expect(bItems).toEqual([{ id: itemB, chat_id: chatB }]);
    expect(await sql("select title, user_id from chats where id = $1", [chatA])).toEqual([{ title: "A", user_id: a }]);
    expect(await sql("select text, deleted_at from items where id = $1", [itemA])).toEqual([{ text: "a", deleted_at: null }]);
  });

  test("blob ids must be blobIdFor(user, sha256)", async () => {
    const u = newUser();
    const c = clientId();
    const hash = sha(`blob-${u}`);
    const good = blobIdFor(u, hash);
    const r = await push(u, c, [
      mut(c, "blobs", "insert", uuidv7(), { sha256: hash, mime: "image/jpeg", size: 123 }),
      mut(c, "blobs", "insert", blobIdFor(newUser(), hash), { sha256: hash, mime: "image/jpeg", size: 123 }),
      mut(c, "blobs", "insert", good, { sha256: hash.toUpperCase(), mime: "image/jpeg", size: 5_000_000_000, width: 4000, height: 3000 }),
      // Second insert of the same content (another device): no-op.
      mut(c, "blobs", "insert", good, { sha256: hash, mime: "image/jpeg", size: 1 }),
    ]);
    expect(r.body.last_mutation_id).toBe(4);
    const p = await pull(u, c);
    expect(p.body.blobs).toHaveLength(1);
    expect(p.body.blobs[0]).toMatchObject({
      id: good,
      user_id: u,
      sha256: hash,
      r2_key: blobR2Key(u, hash),
      mime: "image/jpeg",
      size: 5_000_000_000,
      width: 4000,
      height: 3000,
      duration_ms: null,
      thumb_r2_key: null,
      status: "pending",
    });
  });

  test("invalid mutations and DB errors are skipped without blocking the rest", async () => {
    const u = newUser();
    const c = clientId();
    const chatId = uuidv7();
    const ok1 = uuidv7();
    const ok2 = uuidv7();
    const future = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
    const r = await push(u, c, [
      mut(c, "chats", "insert", chatId, chatData()),
      mut(c, "items", "insert", ok1, { chat_id: chatId, kind: "text", text: "one", created_at: future }),
      mut(c, "items", "insert", uuidv7(), { chat_id: chatId, kind: "sticker", text: "bad kind" }),
      mut(c, "items", "insert", uuidv7(), { chat_id: chatId, kind: "text", text: "nul \u0000 byte" }), // Postgres rejects
      mut(c, "items", "insert", uuidv7(), { chat_id: chatId, kind: "text", meta: { k: "lone \ud800 surrogate" } }),
      mut(c, "items", "insert", uuidv7(), { chat_id: chatId, kind: "text", starred: "yes" }),
      mut(c, "items", "insert", uuidv7(), { chat_id: chatId, kind: "text", text: "x".repeat(100_001) }),
      mut(c, "nope" as any, "insert", uuidv7(), {}),
      mut(c, "chats", "delete" as any, chatId, {}),
      mut(c, "chats", "insert", "not-a-uuid", chatData()),
      mut(c, "chats", "update", chatId, { title: null }),
      mut(c, "items", "insert", ok2, { chat_id: chatId, kind: "text", text: "two" }),
    ]);
    expect(r.status).toBe(200);
    expect(r.body.last_mutation_id).toBe(12);
    const rows = await sql<any>("select id, created_at from items where user_id = $1 order by id", [u]);
    expect(rows.map((x) => x.id)).toEqual([ok1, ok2]);
    // created_at more than 5 minutes ahead is clamped to now.
    expect(new Date(rows[0].created_at).getTime()).toBeLessThan(Date.now() + 60_000);
    expect(await sql("select title from chats where id = $1", [chatId])).toEqual([{ title: "Notes" }]);
  });

  test("applyPush reports inserted link items for unfurling", async () => {
    const u = newUser();
    const c = clientId();
    const chatId = uuidv7();
    const link = uuidv7();
    const text = uuidv7();
    const req = parsePushRequest({
      client_id: c,
      mutations: [
        { id: 1, table: "chats", op: "insert", row_id: chatId, data: chatData() },
        { id: 2, table: "items", op: "insert", row_id: link, data: { chat_id: chatId, kind: "link", meta: { url: "https://example.com" } } },
        { id: 3, table: "items", op: "insert", row_id: text, data: { chat_id: chatId, kind: "text", text: "hi" } },
      ],
    });
    const res = await withTransaction(testDbEnv(), (tx) => applyPush(tx, u, req));
    expect(res).toMatchObject({ last_mutation_id: 3, changed: true, insertedLinkItemIds: [link], applied: 3, invalid: 0 });
    expect(res.version).toBeGreaterThan(0);
    // A retry inserts nothing, so nothing to unfurl.
    const again = await withTransaction(testDbEnv(), (tx) => applyPush(tx, u, req));
    expect(again).toMatchObject({ changed: false, insertedLinkItemIds: [], applied: 0 });
  });
});

test("a large push is applied in one round trip", async () => {
  const u = newUser();
  const c = clientId();
  const chatId = uuidv7();
  const ms = [mut(c, "chats", "insert", chatId, chatData())];
  for (let i = 0; i < 299; i++) ms.push(mut(c, "items", "insert", uuidv7(), { chat_id: chatId, kind: "text", text: `m${i}` }));
  const t = performance.now();
  const r = await push(u, c, ms);
  const ms_ = performance.now() - t;
  expect(r.body.last_mutation_id).toBe(300);
  expect(ms_).toBeLessThan(5000);
  const p = await pullAll(u, c, 1000);
  expect(p.items).toHaveLength(299);
});

describe("pull", () => {
  test("pages through all tables in version order", async () => {
    const u = newUser();
    const c = clientId();
    const chats = [uuidv7(), uuidv7(), uuidv7()];
    const ms: Mutation[] = [];
    for (const [i, chatId] of chats.entries()) {
      ms.push(mut(c, "chats", "insert", chatId, chatData(`chat ${i}`)));
      const hash = sha(`${u}-${i}`);
      ms.push(mut(c, "blobs", "insert", blobIdFor(u, hash), { sha256: hash, mime: "image/png", size: i }));
      ms.push(mut(c, "items", "insert", uuidv7(), { chat_id: chatId, kind: "image", blob_id: blobIdFor(u, hash) }));
    }
    ms.push(mut(c, "chats", "update", chats[0]!, { title: "updated" })); // moves chat 0 to the end
    expect((await push(u, c, ms)).body.last_mutation_id).toBe(10);

    const all: { v: number; t: string }[] = [];
    let cursor = 0;
    const pages: boolean[] = [];
    for (;;) {
      const r = await pull(u, c, cursor, 4);
      expect(r.status).toBe(200);
      const page = [
        ...r.body.chats.map((x) => ({ v: x.version, t: "chats" })),
        ...r.body.items.map((x) => ({ v: x.version, t: "items" })),
        ...r.body.blobs.map((x) => ({ v: x.version, t: "blobs" })),
      ].sort((a, b) => a.v - b.v);
      expect(page.length).toBeLessThanOrEqual(4);
      if (page.length) expect(r.body.cursor).toBe(page.at(-1)!.v);
      for (const e of page) expect(e.v).toBeGreaterThan(cursor);
      all.push(...page);
      pages.push(r.body.more);
      cursor = r.body.cursor;
      if (!r.body.more) break;
    }
    // 3 chats + 3 blobs + 3 items = 9 rows (the update replaced chat 0's version).
    expect(all).toHaveLength(9);
    expect(pages).toEqual([true, true, false]);
    expect(all.map((e) => e.v)).toEqual([...all.map((e) => e.v)].sort((a, b) => a - b));
    expect(new Set(all.map((e) => e.t))).toEqual(new Set(["chats", "items", "blobs"]));
    expect(all.at(-1)!.t).toBe("chats");

    const full = await pullAll(u, c);
    expect(full.chats.find((x) => x.id === chats[0])!.title).toBe("updated");
    expect(full.cursor).toBe(cursor);
    expect(full.last_mutation_id).toBe(10);

    const empty = await pull(u, c, cursor);
    expect(empty.body).toMatchObject({ cursor, more: false, chats: [], items: [], blobs: [] });
  });

  test("only returns the signed-in user's rows", async () => {
    const a = newUser();
    const b = newUser();
    const ca = clientId();
    const cb = clientId();
    await push(a, ca, [mut(ca, "chats", "insert", uuidv7(), chatData("A"))]);
    await push(b, cb, [mut(cb, "chats", "insert", uuidv7(), chatData("B"))]);
    const pa = await pullAll(a, ca);
    expect(pa.chats.map((x) => x.title)).toEqual(["A"]);
    expect(pa.chats.every((x) => x.user_id === a)).toBe(true);
    const pb = await pullAll(b, cb);
    expect(pb.chats.map((x) => x.title)).toEqual(["B"]);
  });

  test("a cursor ahead of the server returns 409 cursor_ahead", async () => {
    const u = newUser();
    const c = clientId();
    const fresh = await pull(u, c, 5);
    expect(fresh.status).toBe(409);
    expect(fresh.body.code).toBe("cursor_ahead");
    expect((await pull(u, c, 0)).status).toBe(200);
    await push(u, c, [mut(c, "chats", "insert", uuidv7(), chatData())]);
    const { cursor } = (await pull(u, c, 0)).body;
    expect((await pull(u, c, cursor)).status).toBe(200);
    expect((await pull(u, c, cursor + 1)).status).toBe(409);
  });
});

describe("versions", () => {
  test("become visible in commit order", async () => {
    const u = newUser();
    const c = clientId();
    await push(u, c, [mut(c, "chats", "insert", uuidv7(), chatData("first"))]);
    const base = (await pull(u, c)).body.cursor;

    const poolA = new Pool({ connectionString: testDatabaseUrl() });
    const poolB = new Pool({ connectionString: testDatabaseUrl() });
    const a = await poolA.connect();
    const b = await poolB.connect();
    try {
      await a.query("begin");
      await b.query("begin");
      const ra = await a.query("insert into chats (id, user_id, title, sort_key) values ($1, $2, 'A', 'a') returning version", [uuidv7(), u]);
      const vA = Number(ra.rows[0].version);
      expect(vA).toBe(base + 1);
      // B's write waits on the user's sync_users row, which A holds until commit.
      let bDone = false;
      const pB = b
        .query("insert into chats (id, user_id, title, sort_key) values ($1, $2, 'B', 'b') returning version", [uuidv7(), u])
        .then((r) => {
          bDone = true;
          return Number(r.rows[0].version);
        });
      await Bun.sleep(1500);
      expect(bDone).toBe(false);
      // A pull now sees neither (A uncommitted).
      expect((await pull(u, c, base)).body.chats).toHaveLength(0);
      await a.query("commit");
      const vB = await pB;
      expect(vB).toBe(vA + 1);
      // Between A's commit and B's commit, a pull sees A only; the cursor then can't skip B.
      const mid = await pull(u, c, base);
      expect(mid.body.chats.map((x) => x.title)).toEqual(["A"]);
      await b.query("commit");
      const after = await pull(u, c, mid.body.cursor);
      expect(after.body.chats.map((x) => x.title)).toEqual(["B"]);
    } finally {
      a.release();
      b.release();
      await poolA.end();
      await poolB.end();
    }
  });
});
