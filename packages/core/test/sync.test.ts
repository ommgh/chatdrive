import { afterEach, describe, expect, test } from "bun:test";
import type { ChatDriveClient } from "../src/client/types";
import { bunDb } from "./helpers/bun-sqlite";
import { FakeServer } from "./helpers/fake-server";
import { makeClient, sleep, waitFor } from "./helpers/util";

const SHA = "a".repeat(64);
let clients: ChatDriveClient[] = [];
function track<T extends ChatDriveClient>(c: T): T {
  clients.push(c);
  return c;
}
afterEach(() => {
  for (const c of clients) c.stop();
  clients = [];
});

describe("sync", () => {
  test("two clients converge, and mutations carry no server-owned columns", async () => {
    const server = new FakeServer();
    const a = track(makeClient(server, { deviceName: "phone" }));
    const b = track(makeClient(server, { deviceName: "laptop" }));
    await a.start();
    await b.start();

    const chat = await a.createChat({ title: "Recipes", emoji: "🍲" });
    const msg = await a.sendText(chat.id, "  dal makhani  ");
    const { blob } = await a.addBlobItem({
      chatId: chat.id, kind: "image", sha256: SHA, mime: "image/png", size: 123, filename: "dal.png", width: 10, height: 20,
    });
    await a.syncNow();
    expect(a.getStatus().pending).toBe(0);

    // b gets it through the poke (no syncNow).
    await waitFor(async () => (await b.listItems(chat.id)).length === 2, "b to receive items");
    const bItems = await b.listItems(chat.id);
    expect(bItems.map((i) => i.kind)).toEqual(["image", "text"]);
    expect(bItems[1]!.text).toBe("dal makhani");
    expect(bItems[1]!.id).toBe(msg.id);
    expect(bItems[1]!.device_id).toBe("phone");
    expect(bItems[1]!.version).toBeGreaterThan(0);
    const bBlob = await b.getBlob(blob.id);
    expect(bBlob?.size).toBe(123); // came as a string from the server
    expect(bBlob?.r2_key).toBe(`u/user-1/b/${SHA}`);
    expect((await b.getChat(chat.id))?.emoji).toBe("🍲");

    // b edits, a converges.
    await b.updateChat(chat.id, { title: "Food", pinned: true });
    await waitFor(async () => (await a.getChat(chat.id))?.title === "Food", "a to see rename");
    expect((await a.getChat(chat.id))?.pinned).toBe(true);
    await b.deleteItem(msg.id);
    await waitFor(async () => (await a.getItem(msg.id)) === null, "a to see delete");

    for (const m of server.pushedMutations()) {
      for (const k of ["id", "user_id", "version", "updated_at", "r2_key", "status"]) expect(m.data).not.toHaveProperty(k);
    }
    expect(server.skipped).toEqual([]);
    const update = server.pushedMutations().find((m) => m.op === "update" && m.table === "chats")!;
    expect(update.data).toEqual({ title: "Food", pinned: true });
    expect(server.requests.every((r) => r.userId === "user-1")).toBe(true);
  });

  test("offline writes are kept and pushed on reconnect, in order", async () => {
    const server = new FakeServer();
    const a = track(makeClient(server));
    await a.start();
    await a.syncNow();
    server.offline = true;
    a.setOnline(false);
    expect(a.getStatus().state).toBe("offline");
    const chat = await a.createChat({ title: "Inbox" });
    for (let i = 0; i < 3; i++) await a.sendText(chat.id, `note ${i}`);
    await sleep(20);
    expect(a.getStatus().pending).toBe(4);
    expect(server.requests.filter((r) => r.path === "/v1/sync/push")).toHaveLength(0);

    server.offline = false;
    a.setOnline(true);
    await waitFor(() => a.getStatus().pending === 0 && a.getStatus().state === "idle", "outbox to drain");
    expect(server.pushedMutations().map((m) => m.id)).toEqual([1, 2, 3, 4]);

    const b = track(makeClient(server, { userId: "user-1" }));
    await b.start();
    await b.syncNow();
    expect((await b.listItems(chat.id)).map((i) => i.text)).toEqual(["note 2", "note 1", "note 0"]);
  });

  test("a network failure without a hint goes offline and retries with backoff", async () => {
    const server = new FakeServer();
    const a = track(makeClient(server));
    await a.start();
    await a.syncNow();
    server.offline = true;
    const chat = await a.createChat({ title: "x" });
    await waitFor(() => a.getStatus().state === "offline", "offline state");
    expect(a.getStatus().pending).toBe(1);
    server.offline = false;
    await waitFor(() => a.getStatus().pending === 0, "retry to push");
    expect(server.user("user-1").chats.has(chat.id)).toBe(true);
    expect(a.getStatus().state).toBe("idle");
    expect(a.getStatus().error).toBeNull();
  });

  test("lost responses are retried idempotently", async () => {
    const server = new FakeServer();
    const a = track(makeClient(server));
    await a.start();
    await a.syncNow();
    const chat = await a.createChat({ title: "x" });
    await a.sendText(chat.id, "once");
    server.dropResponses = 1; // the push is applied but its response is lost
    await a.syncNow();
    await waitFor(() => a.getStatus().pending === 0 && a.getStatus().state === "idle", "retry");
    // Lose a pull response too.
    await a.sendText(chat.id, "twice");
    server.onRequest = (path) => {
      if (path === "/v1/sync/pull") {
        server.onRequest = undefined;
        server.dropResponses = 1;
      }
    };
    await a.syncNow();
    await waitFor(() => a.getStatus().pending === 0 && a.getStatus().state === "idle", "retry pull");
    const u = server.user("user-1");
    expect(u.items.size).toBe(2);
    expect(u.chats.size).toBe(1);
    expect(u.version).toBe(3);
    const pushed = server.pushedMutations().map((m) => m.id);
    expect(pushed.filter((id) => id === 1).length).toBeGreaterThanOrEqual(2); // resent
    expect((await a.listItems(chat.id)).every((i) => i.version > 0)).toBe(true);
  });

  test("pending local rows are not overwritten by a pull", async () => {
    const server = new FakeServer();
    const a = track(makeClient(server));
    const b = track(makeClient(server));
    await a.start();
    await b.start();
    const chat = await a.createChat({ title: "Original" });
    await a.syncNow();
    await b.syncNow();
    expect((await b.getChat(chat.id))?.title).toBe("Original");

    await a.updateChat(chat.id, { title: "From A" });
    await a.syncNow();

    const seen: string[] = [];
    b.onChange(async () => {
      seen.push((await b.getChat(chat.id))?.title ?? "?");
    });
    // While b's pull is on the wire, b renames locally: that row is pending when the page lands.
    let fired = false;
    server.onRequest = async (path, userId) => {
      if (path === "/v1/sync/pull" && userId === "user-1" && !fired) {
        fired = true;
        await b.updateChat(chat.id, { title: "From B" });
      }
    };
    await b.syncNow();
    await waitFor(() => b.getStatus().pending === 0 && b.getStatus().state === "idle", "b to settle");
    await sleep(10);
    expect(fired).toBe(true);
    expect(seen).not.toContain("From A");
    expect((await b.getChat(chat.id))?.title).toBe("From B");
    await waitFor(async () => (await a.getChat(chat.id))?.title === "From B", "a to converge");
  });

  test("pull pages until done and reports initialSync", async () => {
    const server = new FakeServer();
    const a = track(makeClient(server));
    await a.start();
    const chat = await a.createChat({ title: "Many" });
    for (let i = 0; i < 24; i++) await a.sendText(chat.id, `m${i}`);
    await a.syncNow();

    const b = track(makeClient(server, { tuning: { pullLimit: 10 } }));
    const initial: boolean[] = [];
    b.onStatus((s) => initial.push(s.initialSync));
    await b.start();
    await b.syncNow();
    expect((await b.listItems(chat.id, { limit: 100 })).length).toBe(24);
    const pulls = server.requests.filter((r) => r.path === "/v1/sync/pull" && r.body.client_id === b.clientId);
    expect(pulls.map((r) => r.body.cursor).slice(0, 3)).toEqual([0, 10, 20]);
    expect(initial).toContain(true);
    expect(b.getStatus().initialSync).toBe(false);
  });

  test("poke channel: pings, reconnects, and a server-side write reaches the device", async () => {
    const server = new FakeServer();
    const a = track(makeClient(server));
    await a.start();
    await waitFor(() => a.getStatus().connected, "socket open");
    const sock = [...server.sockets][0]!;
    expect(sock.url).toBe("ws://api.test/v1/sync/ws");
    expect(sock.protocols).toEqual(["chatdrive", "tok:user-1"]);
    await waitFor(() => sock.sent.includes("ping"), "ping");

    const item = await a.sendText((await a.createChat({ title: "Links" })).id, "https://example.com/post");
    await a.syncNow();
    expect(item.kind).toBe("link");

    server.disconnectAll();
    await waitFor(() => !a.getStatus().connected, "disconnect");
    await waitFor(() => a.getStatus().connected, "reconnect");

    // A link-preview job updates meta on the server and pokes.
    server.serverUpdate("user-1", "items", item.id, { meta: { url: "https://example.com/post", title: "Great Post" } });
    await waitFor(async () => (await a.getItem(item.id))?.meta?.title === "Great Post", "poke → pull");

    a.setActive(false);
    await waitFor(() => !a.getStatus().connected && server.sockets.size === 0, "socket closed when inactive");
    a.setActive(true);
    await waitFor(() => a.getStatus().connected, "socket reopened");
  });

  test("an edit made while a link preview arrives keeps the preview (meta is never replaced)", async () => {
    const server = new FakeServer();
    const a = track(makeClient(server));
    await a.start();
    const chat = await a.createChat({ title: "Links" });
    const item = await a.sendText(chat.id, "https://example.com/post");
    await a.syncNow();

    // Offline: star the item locally while the server's unfurl job writes the preview.
    server.offline = true;
    a.setOnline(false);
    await a.updateItem(item.id, { starred: true });
    server.serverUpdate("user-1", "items", item.id, {
      meta: { url: "https://example.com/post", title: "Great Post", site_name: "Example" },
    });
    expect((await a.getItem(item.id))?.meta).toEqual({ url: "https://example.com/post" }); // local optimistic row

    server.offline = false;
    a.setOnline(true);
    await waitFor(async () => (await a.getItem(item.id))?.meta?.title === "Great Post", "preview after the edit");
    const local = await a.getItem(item.id);
    expect(local?.starred).toBe(true);
    expect(local?.meta).toEqual({ url: "https://example.com/post", title: "Great Post", site_name: "Example" });
    const serverRow = server.user("user-1").items.get(item.id)!;
    expect(serverRow.meta).toEqual(local!.meta);
    const update = server.pushedMutations().find((m) => m.op === "update" && m.table === "items")!;
    expect(update.data).toEqual({ starred: true }); // no meta in client updates
  });

  test("cursor ahead of the server resets to 0 and keeps the outbox", async () => {
    const server = new FakeServer();
    const errors: unknown[] = [];
    const a = track(makeClient(server, { errors }));
    await a.start();
    const chat = await a.createChat({ title: "Keep" });
    await a.syncNow(); // chat = version 1
    const snap = server.snapshot();
    await a.sendText(chat.id, "lost in restore");
    await a.updateChat(chat.id, { title: "Renamed" });
    await a.syncNow(); // cursor 3, local chat version 3
    server.restoreSnapshot(snap); // server back at version 1
    server.serverUpdate("user-1", "chats", chat.id, { title: "Server" }); // version 2 < local 3

    let written: string | null = null;
    server.onRequest = async (path) => {
      if (path === "/v1/sync/pull" && !written) {
        // A local write lands while the 409 is on its way: it must survive the reset.
        written = (await a.sendText(chat.id, "written during reset")).id;
      }
    };
    await a.syncNow();
    await waitFor(() => a.getStatus().pending === 0 && a.getStatus().state === "idle", "resync");
    const cursors = server.requests.filter((r) => r.path === "/v1/sync/pull").map((r) => r.body.cursor);
    const ahead = cursors.lastIndexOf(3);
    expect(ahead).toBeGreaterThan(0);
    expect(cursors[ahead + 1]).toBe(0); // 409 cursor_ahead → full pull from 0
    expect((await a.getChat(chat.id))?.title).toBe("Server"); // local version was reset, so v2 applied
    expect(written).not.toBeNull();
    expect(server.user("user-1").items.has(written!)).toBe(true);
    expect((await a.getItem(written!))?.version).toBeGreaterThan(0);
  });

  test("a mutation gap the server can't resolve continues as a new client", async () => {
    const server = new FakeServer();
    const errors: unknown[] = [];
    const a = track(makeClient(server, { errors }));
    await a.start();
    const chat = await a.createChat({ title: "x" });
    await a.syncNow();
    const oldClient = a.clientId;
    server.clients.delete(oldClient); // server lost this client's history
    a.setOnline(false);
    await a.sendText(chat.id, "after the gap"); // mutation 2 → gap on a fresh client row
    a.setOnline(true);
    await waitFor(() => a.getStatus().pending === 0 && a.getStatus().state === "idle", "push after rotation");
    expect(a.clientId).not.toBe(oldClient);
    expect(server.clients.get(a.clientId)?.last).toBe(1);
    expect(server.user("user-1").items.size).toBe(1);
    expect(errors.some((e) => String(e).includes("mutation_gap"))).toBe(true);
  });

  test("401 asks for a token again once, then reports an error", async () => {
    const server = new FakeServer();
    server.revoked.add("stale");
    let next: string | null = null;
    const a = track(
      makeClient(server, {
        getToken: async () => {
          const t = next ?? server.tokenFor("user-1");
          next = null;
          return t;
        },
      }),
    );
    await a.start();
    await a.syncNow();
    await waitFor(() => a.getStatus().connected, "socket open");
    next = "stale";
    await a.createChat({ title: "x" });
    await a.syncNow();
    expect(a.getStatus().state).toBe("idle");
    expect(server.user("user-1").chats.size).toBe(1);

    const b = track(makeClient(server, { getToken: async () => "stale" }));
    await b.start();
    await b.syncNow();
    expect(b.getStatus().state).toBe("error");
    expect(b.getStatus().error).toContain("401");
  });

  test("wipe and user switch", async () => {
    const server = new FakeServer();
    const db = bunDb();
    const a = track(makeClient(server, { db }));
    await a.start();
    const chat = await a.createChat({ title: "Mine" });
    await a.syncNow();
    const firstClient = a.clientId;

    // Same user, same db: data and client id survive a restart.
    a.stop();
    const again = track(makeClient(server, { db }));
    await again.start();
    expect(again.clientId).toBe(firstClient);
    expect((await again.listChats()).map((c) => c.id)).toEqual([chat.id]);
    again.stop();

    // Another user on the same db: wiped before anything else.
    const other = track(makeClient(server, { db, userId: "user-2" }));
    await other.start();
    await other.syncNow();
    expect(await other.listChats()).toEqual([]);
    expect(other.clientId).not.toBe(firstClient);
    await other.createChat({ title: "Theirs" });
    expect(other.getStatus().pending).toBe(1);

    await other.wipe();
    expect(await other.listChats()).toEqual([]);
    expect(other.getStatus().pending).toBe(0);
    const outbox = await db.get<{ n: number }>("SELECT count(*) AS n FROM outbox");
    expect(outbox?.n).toBe(0);
    // Outbox ids restart at 1 for the new client id.
    await other.createChat({ title: "After wipe" });
    const row = await db.get<{ id: number }>("SELECT id FROM outbox");
    expect(row?.id).toBe(1);
  });
});
