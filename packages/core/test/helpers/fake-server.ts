// In-memory fake of the sync API (docs/ARCHITECTURE.md, "Sync protocol"), behind a fake fetch and
// a fake WebSocket: per-user version counter stamped on every write, last_mutation_id per client,
// column allowlists, gap → 409 mutation_gap, cursor ahead → 409 cursor_ahead, poke after writes.
// Like @neondatabase/serverless, bigint columns (version, size) come back as strings.

import { blobIdFor, blobR2Key } from "../../src/ids";
import type { Mutation, PullRequest, PushRequest } from "../../src/index";

type Row = Record<string, unknown>;
type Table = "chats" | "items" | "blobs";

const ALLOW: Record<Table, { insert: string[]; update: string[] }> = {
  chats: {
    insert: ["title", "emoji", "color", "pinned", "sort_key", "created_at", "deleted_at"],
    update: ["title", "emoji", "color", "pinned", "sort_key", "deleted_at"],
  },
  items: {
    insert: ["chat_id", "kind", "text", "meta", "blob_id", "reply_to_id", "starred", "device_id", "created_at", "deleted_at"],
    // As on the real server: meta is client-settable only on insert (link previews are server-written).
    update: ["chat_id", "text", "starred", "deleted_at"],
  },
  blobs: {
    insert: ["sha256", "mime", "size", "width", "height", "duration_ms", "created_at"],
    update: ["width", "height", "duration_ms"],
  },
};

const DEFAULTS: Record<Table, Row> = {
  chats: { emoji: null, color: null, pinned: false, deleted_at: null },
  items: { text: null, meta: null, blob_id: null, reply_to_id: null, starred: false, device_id: null, deleted_at: null },
  blobs: { width: null, height: null, duration_ms: null, thumb_r2_key: null, status: "pending" },
};

interface UserData {
  version: number;
  chats: Map<string, Row>;
  items: Map<string, Row>;
  blobs: Map<string, Row>;
}

export interface Forced {
  path: string;
  status: number;
  body: unknown;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

export class FakeServer {
  users = new Map<string, UserData>();
  clients = new Map<string, { user_id: string; last: number }>();
  sockets = new Set<FakeSocket>();
  requests: Array<{ path: string; userId: string | null; body: any }> = [];
  /** Every request fails with a network error. */
  offline = false;
  /** Process the next N requests, then lose the response (network error). */
  dropResponses = 0;
  /** Responses returned instead of processing, matched by path, in order. */
  forced: Forced[] = [];
  /** Tokens that get 401. */
  revoked = new Set<string>();
  /** Runs before a request is processed (after auth). */
  onRequest?: (path: string, userId: string, body: any) => Promise<void> | void;
  /** Mutations skipped for failing validation. */
  skipped: Mutation[] = [];
  maxPullLimit = 1000;

  tokenFor(userId: string): string {
    return `tok:${userId}`;
  }

  userForToken(token: string | null | undefined): string | null {
    if (!token || this.revoked.has(token) || !token.startsWith("tok:")) return null;
    return token.slice(4);
  }

  user(userId: string): UserData {
    let u = this.users.get(userId);
    if (!u) {
      u = { version: 0, chats: new Map(), items: new Map(), blobs: new Map() };
      this.users.set(userId, u);
    }
    return u;
  }

  /** Server-side write that bypasses push (link preview job, thumbnail job…), then pokes. */
  serverUpdate(userId: string, table: Table, id: string, patch: Row): void {
    const u = this.user(userId);
    const row = u[table].get(id);
    if (!row) throw new Error(`no ${table} ${id}`);
    Object.assign(row, patch);
    this.bump(u, row);
    this.poke(userId, u.version);
  }

  /** Copy of all server state, for simulating a database restore later. */
  snapshot(): string {
    const users = [...this.users].map(([id, u]) => [id, { version: u.version, chats: [...u.chats], items: [...u.items], blobs: [...u.blobs] }]);
    return JSON.stringify({ users, clients: [...this.clients] });
  }

  /** Database restore: every table (sync_users, sync_clients, rows) goes back to the snapshot. */
  restoreSnapshot(snap: string): void {
    const s = JSON.parse(snap);
    this.users = new Map(
      s.users.map(([id, u]: [string, any]) => [id, { version: u.version, chats: new Map(u.chats), items: new Map(u.items), blobs: new Map(u.blobs) }]),
    );
    this.clients = new Map(s.clients);
  }

  pushedMutations(): Mutation[] {
    return this.requests.filter((r) => r.path === "/v1/sync/push").flatMap((r) => r.body.mutations as Mutation[]);
  }

  fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    await Promise.resolve();
    if (this.offline) throw new TypeError("Network request failed");
    const auth = new Headers(init?.headers).get("Authorization") ?? "";
    const userId = this.userForToken(auth.replace(/^Bearer /, ""));
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    this.requests.push({ path: url.pathname, userId, body });
    const forcedIdx = this.forced.findIndex((f) => f.path === url.pathname);
    if (forcedIdx >= 0) {
      const f = this.forced.splice(forcedIdx, 1)[0]!;
      return json(f.status, f.body);
    }
    if (!userId) return json(401, { error: "unauthorized", code: "unauthorized" });
    await this.onRequest?.(url.pathname, userId, body);
    let res: Response;
    if (url.pathname === "/v1/sync/push") res = this.push(userId, body as PushRequest);
    else if (url.pathname === "/v1/sync/pull") res = this.pull(userId, body as PullRequest);
    else res = json(404, { error: "not found" });
    if (this.dropResponses > 0) {
      this.dropResponses--;
      throw new TypeError("connection reset");
    }
    return res;
  }) as typeof fetch;

  private push(userId: string, req: PushRequest): Response {
    let c = this.clients.get(req.client_id);
    if (c && c.user_id !== userId) return json(403, { error: "client belongs to another user" });
    if (!c) {
      c = { user_id: userId, last: 0 };
      this.clients.set(req.client_id, c);
    }
    let last = c.last;
    const toApply: Mutation[] = [];
    for (const m of req.mutations) {
      if (m.id <= last) continue;
      if (m.id !== last + 1) return json(409, { error: "mutation_gap", code: "mutation_gap" });
      toApply.push(m);
      last = m.id;
    }
    const u = this.user(userId);
    const before = u.version;
    for (const m of toApply) if (!this.apply(userId, u, m)) this.skipped.push(m);
    c.last = last;
    if (u.version > before) this.poke(userId, u.version);
    return json(200, { last_mutation_id: c.last });
  }

  private apply(userId: string, u: UserData, m: Mutation): boolean {
    const table = m.table as Table;
    if (!ALLOW[table]) return false;
    const rows = u[table];
    const allowed = ALLOW[table][m.op === "insert" ? "insert" : "update"];
    const data: Row = {};
    for (const [k, v] of Object.entries(m.data)) if (allowed.includes(k)) data[k] = v;
    if (typeof data.chat_id === "string" && !u.chats.has(data.chat_id)) return false;
    if (m.op === "insert") {
      if (rows.has(m.row_id)) return true; // on conflict (id) do nothing
      if (table === "items" && typeof data.chat_id !== "string") return false;
      if (table === "blobs") {
        if (typeof data.sha256 !== "string" || blobIdFor(userId, data.sha256) !== m.row_id) return false;
        data.r2_key = blobR2Key(userId, data.sha256);
      }
      const row: Row = { ...DEFAULTS[table], created_at: new Date().toISOString(), ...data, id: m.row_id, user_id: userId };
      this.bump(u, row);
      rows.set(m.row_id, row);
      return true;
    }
    const row = rows.get(m.row_id);
    if (!row) return false;
    Object.assign(row, data);
    this.bump(u, row);
    return true;
  }

  private bump(u: UserData, row: Row): void {
    u.version++;
    row.version = u.version;
    row.updated_at = new Date().toISOString();
  }

  private pull(userId: string, req: PullRequest): Response {
    const c = this.clients.get(req.client_id);
    if (c && c.user_id !== userId) return json(403, { error: "client belongs to another user" });
    const u = this.user(userId);
    if (req.cursor > u.version) return json(409, { error: "cursor_ahead", code: "cursor_ahead" });
    const all: Array<[Table, Row]> = [];
    for (const t of ["chats", "items", "blobs"] as const) {
      for (const row of u[t].values()) if ((row.version as number) > req.cursor) all.push([t, row]);
    }
    all.sort((a, b) => (a[1].version as number) - (b[1].version as number));
    const limit = Math.min(req.limit ?? this.maxPullLimit, this.maxPullLimit);
    const page = all.slice(0, limit);
    const out = { chats: [] as Row[], items: [] as Row[], blobs: [] as Row[] };
    for (const [t, row] of page) {
      const copy: Row = JSON.parse(JSON.stringify(row));
      copy.version = String(copy.version);
      if (t === "blobs") copy.size = String(copy.size);
      out[t].push(copy);
    }
    return json(200, {
      cursor: page.length ? (page[page.length - 1]![1].version as number) : req.cursor,
      last_mutation_id: c?.last ?? 0,
      ...out,
      more: all.length > limit,
    });
  }

  poke(userId: string, version: number): void {
    for (const s of this.sockets) if (s.userId === userId) s.deliver(JSON.stringify({ type: "poke", version }));
  }

  /** Drop every socket (as if the Durable Object restarted). */
  disconnectAll(): void {
    for (const s of [...this.sockets]) s.serverClose();
  }

  get WebSocket(): typeof WebSocket {
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    const server = this;
    return class extends FakeSocket {
      constructor(url: string, protocols?: string | string[]) {
        super(server, url, protocols);
      }
    } as unknown as typeof WebSocket;
  }
}

export class FakeSocket {
  readyState = 0;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  sent: string[] = [];
  userId: string | null;

  constructor(
    private server: FakeServer,
    readonly url: string,
    readonly protocols?: string | string[],
  ) {
    const p = Array.isArray(protocols) ? protocols : protocols ? [protocols] : [];
    this.userId = p[0] === "chatdrive" ? server.userForToken(p[1]) : null;
    server.sockets.add(this);
    setTimeout(() => {
      if (this.readyState !== 0) return;
      if (!this.userId || server.offline) {
        this.readyState = 3;
        server.sockets.delete(this);
        this.onerror?.({});
        this.onclose?.({ code: 1006 });
        return;
      }
      this.readyState = 1;
      this.onopen?.({});
    }, 0);
  }

  send(data: string): void {
    if (this.readyState !== 1) throw new Error("socket not open");
    this.sent.push(data);
    if (data === "ping") this.deliver("pong");
  }

  deliver(data: string): void {
    setTimeout(() => {
      if (this.readyState === 1) this.onmessage?.({ data });
    }, 0);
  }

  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.server.sockets.delete(this);
    setTimeout(() => this.onclose?.({ code: 1000 }), 0);
  }

  serverClose(): void {
    this.close();
  }
}
