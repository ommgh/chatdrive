import { afterEach, describe, expect, test } from "bun:test";
import { keyBetween, normalizeTimestamp } from "../src/client";
import type { ChatDriveClient } from "../src/client/types";
import { blobIdFor } from "../src/ids";
import { bunDb, type TestDb } from "./helpers/bun-sqlite";
import { FakeServer } from "./helpers/fake-server";
import { makeClient, sleep } from "./helpers/util";

let clients: ChatDriveClient[] = [];
afterEach(() => {
  for (const c of clients) c.stop();
  clients = [];
});

/** A client that is opened (migrated) but not syncing. */
async function local(db: TestDb = bunDb(), server = new FakeServer()) {
  const c = makeClient(server, { db });
  clients.push(c);
  await c.listChats(); // opens and migrates
  return { c, db, server };
}

async function outbox(db: TestDb) {
  const rows = await db.all<{ id: number; tbl: string; op: string; row_id: string; data: string }>("SELECT * FROM outbox ORDER BY id");
  return rows.map((r) => ({ ...r, data: JSON.parse(r.data) as Record<string, unknown> }));
}

describe("writes", () => {
  test("each write is a row plus one outbox entry; reads hide soft-deleted rows", async () => {
    const { c, db } = await local();
    const chat = await c.createChat({ title: "  Docs  ", color: "#fff" });
    expect(chat.title).toBe("Docs");
    expect(chat.user_id).toBe("user-1");
    expect(chat.version).toBe(0);
    const item = await c.sendText(chat.id, "hello");
    await c.updateItem(item.id, { starred: true });
    await c.updateChat(chat.id, { emoji: "📄" });
    await c.deleteItem(item.id);
    await c.deleteItem(item.id); // idempotent
    const ob = await outbox(db);
    expect(ob.map((o) => `${o.tbl}:${o.op}`)).toEqual(["chats:insert", "items:insert", "items:update", "chats:update", "items:update"]);
    expect(ob[0]!.data).toEqual({ title: "Docs", emoji: null, color: "#fff", pinned: false, sort_key: chat.sort_key, created_at: chat.created_at });
    expect(ob[1]!.data).toMatchObject({ chat_id: chat.id, kind: "text", text: "hello", starred: false, device_id: "test" });
    expect(ob[2]!.data).toEqual({ starred: true });
    expect(Object.keys(ob[4]!.data)).toEqual(["deleted_at"]);
    expect(await c.getItem(item.id)).toBeNull();
    expect(await c.listItems(chat.id)).toEqual([]);
    expect(c.getStatus().pending).toBe(5);

    await c.deleteChat(chat.id);
    expect(await c.getChat(chat.id)).toBeNull();
    expect(await c.listChats()).toEqual([]);
    await expect(c.sendText(chat.id, "x")).rejects.toThrow("not found");
    await expect(c.sendText(chat.id, "   ")).rejects.toThrow("empty");
  });

  test("link detection", async () => {
    const { c } = await local();
    const chat = await c.createChat({ title: "L" });
    const link = await c.sendText(chat.id, "  https://example.com/a?b=1#c  ");
    expect(link.kind).toBe("link");
    expect(link.meta).toEqual({ url: "https://example.com/a?b=1#c" });
    expect(link.text).toBeNull();
    expect((await c.sendText(chat.id, "HTTP://EXAMPLE.COM")).kind).toBe("link");
    expect((await c.sendText(chat.id, "see https://x.com")).kind).toBe("text");
    expect((await c.sendText(chat.id, "https://x.com and more")).kind).toBe("text");
    expect((await c.sendText(chat.id, "ftp://x.com")).kind).toBe("text");
    expect((await c.sendText(chat.id, "https://")).kind).toBe("text");
    const reply = await c.sendText(chat.id, "re", { replyToId: link.id });
    expect(reply.reply_to_id).toBe(link.id);
  });

  test("addBlobItem dedupes blobs by content hash", async () => {
    const { c, db } = await local();
    const chat = await c.createChat({ title: "Media" });
    const sha = "ABCDEF".repeat(10) + "0123";
    const first = await c.addBlobItem({ chatId: chat.id, kind: "file", sha256: sha, mime: "application/pdf", size: 5000, filename: "a.pdf", caption: " doc " });
    expect(first.blobIsNew).toBe(true);
    expect(first.blob.id).toBe(blobIdFor("user-1", sha.toLowerCase()));
    expect(first.blob.sha256).toBe(sha.toLowerCase());
    expect(first.blob.status).toBe("pending");
    expect(first.item.blob_id).toBe(first.blob.id);
    expect(first.item.text).toBe("doc");
    expect(first.item.meta).toEqual({ filename: "a.pdf", mime: "application/pdf", size: 5000 });
    const second = await c.addBlobItem({ chatId: chat.id, kind: "file", sha256: sha, mime: "application/pdf", size: 5000, filename: "copy.pdf" });
    expect(second.blobIsNew).toBe(false);
    expect(second.blob.id).toBe(first.blob.id);
    expect(second.item.text).toBeNull();
    const ob = await outbox(db);
    expect(ob.filter((o) => o.tbl === "blobs")).toHaveLength(1);
    const blobMut = ob.find((o) => o.tbl === "blobs")!;
    expect(blobMut.data).toEqual({ sha256: sha.toLowerCase(), mime: "application/pdf", size: 5000, width: null, height: null, duration_ms: null, created_at: first.blob.created_at });
    expect(ob.map((o) => o.tbl)).toEqual(["chats", "blobs", "items", "items"]);
  });

  test("onChange fires after commit with the changed tables, coalesced", async () => {
    const { c } = await local();
    const chat = await c.createChat({ title: "x" });
    await sleep(5);
    const events: string[][] = [];
    c.onChange((t) => events.push(t));
    await Promise.all([c.sendText(chat.id, "1"), c.sendText(chat.id, "2"), c.updateChat(chat.id, { title: "y" })]);
    await sleep(5);
    expect(events).toEqual([["chats", "items"]]);
  });
});

describe("reads", () => {
  test("listChats: pinned first, then by last activity, with counts and last item", async () => {
    const { c } = await local();
    const a = await c.createChat({ title: "A" });
    await sleep(2);
    const b = await c.createChat({ title: "B" });
    await sleep(2);
    const d = await c.createChat({ title: "D" });
    expect(b.sort_key < a.sort_key).toBe(true); // new chats go to the top
    expect(d.sort_key < b.sort_key).toBe(true);
    expect((await c.listChats()).map((x) => x.title)).toEqual(["D", "B", "A"]);

    await sleep(2);
    await c.sendText(a.id, "first");
    await sleep(2);
    const last = await c.sendText(a.id, "https://a.example");
    expect((await c.listChats()).map((x) => x.title)).toEqual(["A", "D", "B"]);
    await c.updateChat(b.id, { pinned: true });
    const list = await c.listChats();
    expect(list.map((x) => x.title)).toEqual(["B", "A", "D"]);
    const sa = list[1]!;
    expect(sa.item_count).toBe(2);
    expect(sa.last_item).toEqual({ id: last.id, kind: "link", text: null, meta: { url: "https://a.example" }, created_at: last.created_at });
    expect(sa.last_activity_at).toBe(last.created_at);
    expect(list[0]!.last_item).toBeNull();
    expect(list[0]!.last_activity_at).toBe(b.created_at);
    expect(list[0]!.pinned).toBe(true);

    await c.deleteItem(last.id);
    const after = (await c.listChats()).find((x) => x.id === a.id)!;
    expect(after.item_count).toBe(1);
    expect(after.last_item?.text).toBe("first");
  });

  test("listItems pages newest first; kind and starred views span chats", async () => {
    const { c } = await local();
    const c1 = await c.createChat({ title: "1" });
    const c2 = await c.createChat({ title: "2" });
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) ids.push((await c.sendText(i % 2 ? c2.id : c1.id, i === 3 ? "https://x.dev" : `t${i}`)).id);
    const all1 = await c.listItems(c1.id);
    expect(all1.map((i) => i.text)).toEqual(["t6", "t4", "t2", "t0"]);
    const page1 = await c.listItems(c1.id, { limit: 2 });
    const page2 = await c.listItems(c1.id, { limit: 2, before: page1[1]!.id });
    expect([...page1, ...page2].map((i) => i.text)).toEqual(["t6", "t4", "t2", "t0"]);
    expect(await c.listItems(c1.id, { before: page2[1]!.id })).toEqual([]);

    expect((await c.listItemsByKind(["link"])).map((i) => i.id)).toEqual([ids[3]!]);
    expect((await c.listItemsByKind(["text", "link"], { limit: 3 })).map((i) => i.id)).toEqual([ids[6], ids[5], ids[4]]);
    await c.updateItem(ids[0]!, { starred: true });
    await c.updateItem(ids[5]!, { starred: true });
    expect((await c.listStarred()).map((i) => i.id)).toEqual([ids[5], ids[0]]);

    await c.updateItem(ids[0]!, { chat_id: c2.id });
    expect((await c.listItems(c2.id)).map((i) => i.id)).toContain(ids[0]!);
    await expect(c.updateItem(ids[0]!, { chat_id: "nope" })).rejects.toThrow("not found");

    await c.deleteChat(c2.id);
    expect((await c.listStarred()).map((i) => i.id)).toEqual([]);
    expect(await c.listItemsByKind(["link"])).toEqual([]);
  });
});

async function seedSearch(c: ChatDriveClient, server: FakeServer) {
  const recipes = await c.createChat({ title: "Recipes", emoji: "🍲" });
  const work = await c.createChat({ title: "Work" });
  const t1 = await c.sendText(recipes.id, "Grandma's paneer recipe with lots of butter");
  const t2 = await c.sendText(work.id, "Quarterly report draft");
  const link = await c.sendText(work.id, "https://blog.example.com/posts/42");
  const file = await c.addBlobItem({ chatId: work.id, kind: "file", sha256: "b".repeat(64), mime: "application/pdf", size: 1, filename: "invoice-march.pdf" });
  const gone = await c.sendText(recipes.id, "paneer tikka (deleted)");
  await c.deleteItem(gone.id);
  await c.syncNow();
  // The link-preview job fills in the title on the server; the pulled update must reach the index.
  server.serverUpdate("user-1", "items", link.id, {
    meta: { url: "https://blog.example.com/posts/42", title: "Sourdough Bread Guide", site_name: "Example Blog" },
  });
  await c.syncNow();
  return { recipes, work, t1, t2, link, file: file.item };
}

for (const mode of ["fts", "like"] as const) {
  test(`search (${mode})`, async () => {
    const server = new FakeServer();
    const db = bunDb({ noFts: mode === "like" });
    const c = makeClient(server, { db });
    clients.push(c);
    await c.start();
    const s = await seedSearch(c, server);
    const fts = await db.get("SELECT name FROM sqlite_master WHERE name = 'items_fts'");
    expect(Boolean(fts)).toBe(mode === "fts");

    const paneer = await c.search("paneer");
    expect(paneer.map((r) => r.item.id)).toEqual([s.t1.id]);
    expect(paneer[0]!.snippet).toContain("[[paneer]]");
    expect(paneer[0]!.chat).toEqual({ id: s.recipes.id, title: "Recipes", emoji: "🍲", color: null });

    expect((await c.search("PANE")).map((r) => r.item.id)).toEqual([s.t1.id]); // prefix, case-insensitive
    expect((await c.search("paneer butter")).map((r) => r.item.id)).toEqual([s.t1.id]); // AND
    expect(await c.search("paneer report")).toEqual([]);
    expect((await c.search("sourdough")).map((r) => r.item.id)).toEqual([s.link.id]); // pulled meta title
    expect((await c.search("sourdough"))[0]!.snippet).toContain("[[Sourdough]]");
    expect((await c.search("blog.example")).map((r) => r.item.id)).toEqual([s.link.id]); // url
    expect((await c.search("invoice")).map((r) => r.item.id)).toEqual([s.file.id]); // filename
    expect((await c.search("report", { kinds: ["link"] })).length).toBe(0);
    expect((await c.search("report", { kinds: ["text"] })).length).toBe(1);
    expect((await c.search("paneer", { chatId: s.work.id })).length).toBe(0);
    expect(await c.search("   ")).toEqual([]);
    expect(await c.search('" - *')).toEqual([]);
    expect((await c.search('"paneer')).length).toBe(1);

    await c.updateItem(s.t2.id, { text: "Final annual summary" });
    expect(await c.search("quarterly")).toEqual([]);
    expect((await c.search("annual")).map((r) => r.item.id)).toEqual([s.t2.id]);
    await c.deleteChat(s.recipes.id);
    expect(await c.search("paneer")).toEqual([]);
  });
}

describe("local files", () => {
  test("upload bookkeeping is local-only", async () => {
    const { c, db } = await local();
    const chat = await c.createChat({ title: "x" });
    const { blob } = await c.addBlobItem({ chatId: chat.id, kind: "image", sha256: "c".repeat(64), mime: "image/jpeg", size: 9, filename: "p.jpg" });
    const other = await c.addBlobItem({ chatId: chat.id, kind: "file", sha256: "d".repeat(64), mime: "text/plain", size: 1, filename: "n.txt" });
    const before = (await outbox(db)).length;

    expect(await c.getLocalFile(blob.id)).toBeNull();
    await c.setLocalFile(blob.id, { uri: "file:///p.jpg", thumbUri: "file:///p.thumb.webp", needsUpload: true });
    await sleep(2);
    await c.setLocalFile(other.blob.id, { uri: "file:///n.txt", needsUpload: true });
    expect(await c.getLocalFile(blob.id)).toEqual({
      blob_id: blob.id, uri: "file:///p.jpg", thumb_uri: "file:///p.thumb.webp",
      original_uploaded: false, thumb_uploaded: false, attempts: 0, last_error: null,
    });
    expect((await c.getLocalFile(other.blob.id))?.thumb_uploaded).toBe(true); // no thumbnail to upload
    let pending = await c.listPendingUploads();
    expect(pending.map((p) => p.blob.id)).toEqual([blob.id, other.blob.id]);
    expect(pending[0]!.blob.mime).toBe("image/jpeg");
    expect(pending[0]!.file.uri).toBe("file:///p.jpg");

    await c.updateLocalFile(blob.id, { original_uploaded: true, attempts: 1, last_error: "timeout" });
    pending = await c.listPendingUploads();
    expect(pending.map((p) => p.blob.id)).toEqual([blob.id, other.blob.id]); // thumb still pending
    expect(pending[0]!.file).toMatchObject({ original_uploaded: true, attempts: 1, last_error: "timeout" });
    await c.updateLocalFile(blob.id, { thumb_uploaded: true, last_error: null });
    await c.updateLocalFile(other.blob.id, { original_uploaded: true });
    expect(await c.listPendingUploads()).toEqual([]);

    // A cached download needs no upload; re-registering never un-uploads.
    await c.setLocalFile(blob.id, { uri: "file:///moved.jpg", needsUpload: true });
    expect(await c.getLocalFile(blob.id)).toMatchObject({ uri: "file:///moved.jpg", original_uploaded: true, thumb_uploaded: true });
    expect((await outbox(db)).length).toBe(before);
    expect(c.getStatus().pending).toBe(before);
  });
});

describe("helpers", () => {
  test("keyBetween keeps order", () => {
    let keys = [keyBetween(null, null)];
    for (let i = 0; i < 200; i++) keys.unshift(keyBetween(null, keys[0]!)); // prepend
    for (let i = 0; i < 50; i++) keys.push(keyBetween(keys[keys.length - 1]!, null)); // append
    for (let i = 0; i < 300; i++) {
      const j = Math.floor(Math.random() * (keys.length - 1));
      keys.splice(j + 1, 0, keyBetween(keys[j]!, keys[j + 1]!));
    }
    const sorted = [...keys].sort();
    expect(keys).toEqual(sorted);
    expect(new Set(keys).size).toBe(keys.length);
    expect(Math.max(...keys.map((k) => k.length))).toBeLessThan(40);
    expect(() => keyBetween("a1", "a0")).toThrow();
  });

  test("normalizeTimestamp", () => {
    expect(normalizeTimestamp("2026-12-19T10:00:00Z")).toBe("2026-12-19T10:00:00.000Z");
    expect(normalizeTimestamp("2026-12-19 10:00:00.123456+00")).toBe("2026-12-19T10:00:00.123Z");
    expect(normalizeTimestamp("2026-12-19 15:30:00.5+05:30")).toBe("2026-12-19T10:00:00.500Z");
    expect(normalizeTimestamp("2026-12-19T05:00:00-0500")).toBe("2026-12-19T10:00:00.000Z");
    expect(normalizeTimestamp(new Date(Date.UTC(2026, 11, 19, 10)))).toBe("2026-12-19T10:00:00.000Z");
    expect(normalizeTimestamp(null)).toBeNull();
  });
});
