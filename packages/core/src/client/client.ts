// The client sync engine: local SQLite reads/writes, the outbox, push/pull, and the WebSocket
// poke channel. Follows docs/ARCHITECTURE.md, "Sync protocol". Platform-agnostic: it only uses
// the LocalDb adapter, fetch, WebSocket and timers.

import type { Blob, Chat, Id, Item, ItemKind, Mutation, PullResponse, PushResponse, SyncTable } from "../index";
import { blobIdFor, blobR2Key, uuidv7 } from "../ids";
import { HttpError, NetworkError, SignedOutError, postJson } from "./http";
import {
  INSERT_FIELDS,
  insertRow,
  pick,
  rowToBlob,
  rowToChat,
  rowToItem,
  toSqlValue,
  updateRow,
  upsertServerRow,
} from "./rows";
import { ensureFts, migrate } from "./schema";
import { queryWords, searchFts, searchLike } from "./search";
import { safeKeyBetween } from "./sortkey";
import type {
  ChangeListener,
  ChatDriveClient,
  ChatSummary,
  ClientOptions,
  LocalDbExecutor,
  LocalFileRecord,
  NewBlobInput,
  SearchResult,
  SqlValue,
  SyncStatus,
} from "./types";

/** Timing knobs. Defaults suit production; tests shrink them. */
export interface EngineTuning {
  /** Delay between a local write and its push, so bursts go in one request. Default 100 ms. */
  pushDebounceMs?: number;
  /** Retry and reconnect backoff: base doubles per failure up to max, with jitter. 1 s → 60 s. */
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  /** WebSocket keepalive "ping" interval. Default 30 s. */
  pingIntervalMs?: number;
  /** Rows per pull page (sent as PullRequest.limit). Default 500. */
  pullLimit?: number;
  /** Mutations per push request. Default 100. */
  pushBatchSize?: number;
}

// Same as SYNC_TABLES in ../index; not imported at runtime to avoid an index ⇄ client cycle.
const SYNC_TABLES: readonly SyncTable[] = ["chats", "items", "blobs"];
const DEFAULT_LIMIT = 50;
const WS_PROTOCOL = "chatdrive";
const WS_OPEN = 1;
const URL_RE = /^https?:\/\/[^\s/?#]+[^\s]*$/i;

class Aborted extends Error {
  constructor() {
    super("aborted");
    this.name = "Aborted";
  }
}

/** Serializes the engine's transactions: adapters never see two at once. */
class Mutex {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(fn, fn);
    this.tail = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }
}

type Row = Record<string, unknown>;

function nowIso(): string {
  return new Date().toISOString();
}

function clampLimit(limit: number | undefined): number {
  const n = Math.floor(limit ?? DEFAULT_LIMIT);
  return Number.isFinite(n) ? Math.min(Math.max(n, 1), 1000) : DEFAULT_LIMIT;
}

function sameStatus(a: SyncStatus, b: SyncStatus): boolean {
  return (
    a.state === b.state &&
    a.pending === b.pending &&
    a.connected === b.connected &&
    a.initialSync === b.initialSync &&
    a.lastSyncedAt === b.lastSyncedAt &&
    a.error === b.error
  );
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function createClient(options: ClientOptions, tuning: EngineTuning = {}): ChatDriveClient {
  return new Engine(options, tuning);
}

class Engine implements ChatDriveClient {
  readonly userId: string;
  private readonly db: ClientOptions["db"];
  private readonly api: ClientOptions["api"];
  private readonly deviceName: string | null;
  private readonly onError?: (error: unknown) => void;
  private readonly t: Required<EngineTuning>;

  private readonly lock = new Mutex();
  private openPromise: Promise<void> | null = null;
  private startPromise: Promise<void> | null = null;
  private fts = false;
  private _clientId = "";
  private cursor = 0;

  // Lifecycle and hints
  private running = false;
  private active = true;
  private online = true;
  /** Bumped by stop() and wipe(): in-flight sync work from an older epoch is dropped. */
  private epoch = 0;

  // Sync loop
  private loop: Promise<void> | null = null;
  private again = false;
  private pushTimer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private backoffAttempt = 0;

  // WebSocket
  private ws: WebSocket | null = null;
  private wsGen = 0;
  private wsConnecting = false;
  private wsOpenedOnce = false;
  private wsAttempt = 0;
  private wsRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;

  // Listeners
  private readonly changeListeners = new Set<ChangeListener>();
  private readonly statusListeners = new Set<(s: SyncStatus) => void>();
  private readonly changedTables = new Set<SyncTable>();
  private changeTimer: ReturnType<typeof setTimeout> | null = null;
  private status: SyncStatus = {
    state: "idle",
    pending: 0,
    connected: false,
    initialSync: false,
    lastSyncedAt: null,
    error: null,
  };

  constructor(options: ClientOptions, tuning: EngineTuning) {
    this.userId = options.userId;
    this.db = options.db;
    this.api = { ...options.api, baseUrl: options.api.baseUrl.replace(/\/+$/, "") };
    this.deviceName = options.deviceName ?? null;
    this.onError = options.onError;
    this.t = {
      pushDebounceMs: tuning.pushDebounceMs ?? 100,
      backoffBaseMs: tuning.backoffBaseMs ?? 1000,
      backoffMaxMs: tuning.backoffMaxMs ?? 60_000,
      pingIntervalMs: tuning.pingIntervalMs ?? 30_000,
      pullLimit: tuning.pullLimit ?? 500,
      pushBatchSize: tuning.pushBatchSize ?? 100,
    };
  }

  get clientId(): string {
    return this._clientId;
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  private ensureOpen(): Promise<void> {
    if (!this.openPromise) {
      this.openPromise = this.open().catch((e) => {
        this.openPromise = null;
        throw e;
      });
    }
    return this.openPromise;
  }

  private async open(): Promise<void> {
    await this.lock.run(async () => {
      await migrate(this.db);
      this.fts = await ensureFts(this.db);
    });
    const state = await this.readState();
    if (state.user_id && state.user_id !== this.userId) {
      await this.wipeRows();
    } else {
      const clientId = state.client_id || uuidv7();
      await this.lock.run(() =>
        this.db.transaction(async (tx) => {
          await setState(tx, "client_id", clientId);
          await setState(tx, "user_id", this.userId);
        }),
      );
      this._clientId = clientId;
      this.cursor = Number(state.cursor ?? 0) || 0;
    }
    await this.refreshPending();
  }

  private async readState(): Promise<Record<string, string | null>> {
    const rows = await this.db.all<{ key: string; value: string | null }>("SELECT key, value FROM sync_state");
    const out: Record<string, string | null> = {};
    for (const r of rows) out[r.key] = r.value;
    return out;
  }

  start(): Promise<void> {
    if (!this.startPromise) {
      this.startPromise = (async () => {
        await this.ensureOpen();
        this.running = true;
        this.epoch++;
        this.connect();
        void this.requestSync();
      })().catch((e) => {
        this.startPromise = null;
        throw e;
      });
    }
    return this.startPromise;
  }

  stop(): void {
    this.running = false;
    this.startPromise = null;
    this.epoch++;
    this.clearTimer("pushTimer");
    this.clearTimer("retryTimer");
    this.disconnect();
    if (this.status.state === "syncing") this.setStatus({ state: "idle", initialSync: false });
  }

  async syncNow(): Promise<void> {
    await this.ensureOpen();
    this.clearTimer("pushTimer");
    await this.requestSync();
  }

  setActive(active: boolean): void {
    this.active = active;
    if (!active) {
      this.disconnect();
      return;
    }
    this.connect();
    void this.requestSync();
  }

  setOnline(online: boolean): void {
    this.online = online;
    if (!online) {
      this.clearTimer("retryTimer");
      this.clearTimer("pushTimer");
      this.disconnect();
      this.setStatus({ state: "offline", initialSync: false });
      return;
    }
    this.backoffAttempt = 0;
    this.wsAttempt = 0;
    this.connect();
    void this.requestSync();
  }

  async wipe(): Promise<void> {
    this.stop();
    await this.ensureOpen();
    await this.wipeRows();
    this.setStatus({ state: "idle", pending: 0, connected: false, initialSync: false, lastSyncedAt: null, error: null });
    this.emitChange([...SYNC_TABLES]);
  }

  /** Delete every row (schema stays), start over with a new client id. */
  private async wipeRows(): Promise<void> {
    const clientId = uuidv7();
    await this.lock.run(() =>
      this.db.transaction(async (tx) => {
        for (const t of ["chats", "items", "blobs", "outbox", "sync_state", "local_files"]) {
          await tx.run(`DELETE FROM ${t}`);
        }
        if (this.fts) await tx.run("DELETE FROM items_fts");
        // A new client id starts at mutation 1 on the server, so outbox ids must restart too.
        await tx.run("DELETE FROM sqlite_sequence WHERE name = 'outbox'");
        await setState(tx, "client_id", clientId);
        await setState(tx, "user_id", this.userId);
        await setState(tx, "cursor", "0");
      }),
    );
    this._clientId = clientId;
    this.cursor = 0;
  }

  // -------------------------------------------------------------------------
  // Listeners and status
  // -------------------------------------------------------------------------

  onChange(listener: ChangeListener): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  onStatus(listener: (status: SyncStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  getStatus(): SyncStatus {
    return this.status;
  }

  private setStatus(patch: Partial<SyncStatus>): void {
    const next = { ...this.status, ...patch };
    if (sameStatus(next, this.status)) return;
    this.status = next;
    for (const l of this.statusListeners) {
      try {
        l(next);
      } catch (e) {
        this.report(e);
      }
    }
  }

  /** Coalesced per tick: many writes in a row fire one change event. */
  private emitChange(tables: Iterable<SyncTable>): void {
    for (const t of tables) this.changedTables.add(t);
    if (this.changedTables.size === 0 || this.changeTimer) return;
    this.changeTimer = setTimeout(() => {
      this.changeTimer = null;
      const changed = SYNC_TABLES.filter((t) => this.changedTables.has(t));
      this.changedTables.clear();
      if (!changed.length) return;
      for (const l of this.changeListeners) {
        try {
          l(changed);
        } catch (e) {
          this.report(e);
        }
      }
    }, 0);
  }

  private async refreshPending(): Promise<void> {
    const row = await this.db.get<{ n: number }>("SELECT count(*) AS n FROM outbox");
    this.setStatus({ pending: Number(row?.n ?? 0) });
  }

  private report(e: unknown): void {
    try {
      this.onError?.(e);
    } catch {
      // ignore
    }
  }

  private clearTimer(name: "pushTimer" | "retryTimer" | "wsRetryTimer"): void {
    const t = this[name];
    if (t) clearTimeout(t);
    this[name] = null;
  }

  private backoff(attempt: number): number {
    const base = Math.min(this.t.backoffMaxMs, this.t.backoffBaseMs * 2 ** Math.min(attempt, 30));
    return Math.round(base * (0.5 + Math.random() * 0.5));
  }

  // -------------------------------------------------------------------------
  // Writes: one transaction = table change + outbox entry
  // -------------------------------------------------------------------------

  private async write<T>(tables: SyncTable[], fn: (tx: LocalDbExecutor) => Promise<T>): Promise<T> {
    await this.ensureOpen();
    const result = await this.lock.run(() => this.db.transaction(fn));
    this.emitChange(tables);
    await this.refreshPending();
    this.schedulePush();
    return result;
  }

  private schedulePush(): void {
    if (!this.running || !this.online || this.pushTimer) return;
    this.pushTimer = setTimeout(() => {
      this.pushTimer = null;
      void this.requestSync();
    }, this.t.pushDebounceMs);
  }

  async createChat(input: { title: string; emoji?: string | null; color?: string | null }): Promise<Chat> {
    const title = input.title.trim();
    if (!title) throw new Error("chat title is required");
    return this.write(["chats"], async (tx) => {
      const top = await tx.get<{ k: string | null }>("SELECT min(sort_key) AS k FROM chats WHERE deleted_at IS NULL");
      const now = nowIso();
      const chat: Chat = {
        id: uuidv7(),
        user_id: this.userId,
        title,
        emoji: input.emoji ?? null,
        color: input.color ?? null,
        pinned: false,
        sort_key: safeKeyBetween(null, top?.k ?? null),
        version: 0,
        created_at: now,
        updated_at: now,
        deleted_at: null,
      };
      await insertRow(tx, "chats", chat);
      await enqueue(tx, "chats", "insert", chat.id, pick(chat, INSERT_FIELDS.chats));
      return chat;
    });
  }

  async updateChat(id: Id, patch: Partial<Pick<Chat, "title" | "emoji" | "color" | "pinned" | "sort_key">>): Promise<void> {
    const data = pick(patch, ["title", "emoji", "color", "pinned", "sort_key"]);
    if (typeof data.title === "string") {
      data.title = data.title.trim();
      if (!data.title) throw new Error("chat title is required");
    }
    if ("pinned" in data) data.pinned = !!data.pinned;
    if (!Object.keys(data).length) return;
    await this.write(["chats"], async (tx) => {
      await requireRow(tx, "chats", id);
      await updateRow(tx, "chats", id, { ...data, updated_at: nowIso() });
      await enqueue(tx, "chats", "update", id, data);
    });
  }

  async deleteChat(id: Id): Promise<void> {
    await this.softDelete("chats", id);
  }

  async sendText(chatId: Id, text: string, opts?: { replyToId?: Id | null }): Promise<Item> {
    const trimmed = text.trim();
    if (!trimmed) throw new Error("message is empty");
    const isLink = URL_RE.test(trimmed);
    return this.insertItem({
      chat_id: chatId,
      kind: isLink ? "link" : "text",
      text: isLink ? null : trimmed,
      meta: isLink ? { url: trimmed } : null,
      blob_id: null,
      reply_to_id: opts?.replyToId ?? null,
    });
  }

  private async insertItem(
    fields: Pick<Item, "chat_id" | "kind" | "text" | "meta" | "blob_id" | "reply_to_id">,
    before?: (tx: LocalDbExecutor) => Promise<void>,
  ): Promise<Item> {
    return this.write(before ? ["blobs", "items"] : ["items"], async (tx) => {
      await requireRow(tx, "chats", fields.chat_id);
      if (before) await before(tx);
      const now = nowIso();
      const item: Item = {
        id: uuidv7(),
        user_id: this.userId,
        ...fields,
        starred: false,
        device_id: this.deviceName,
        version: 0,
        created_at: now,
        updated_at: now,
        deleted_at: null,
      };
      await insertRow(tx, "items", item);
      await enqueue(tx, "items", "insert", item.id, pick(item, INSERT_FIELDS.items));
      return item;
    });
  }

  async addBlobItem(input: NewBlobInput): Promise<{ item: Item; blob: Blob; blobIsNew: boolean }> {
    const sha256 = input.sha256.toLowerCase();
    const blobId = blobIdFor(this.userId, sha256);
    const out: { blob: Blob | null; isNew: boolean } = { blob: null, isNew: false };
    const caption = input.caption?.trim() || null;
    const item = await this.insertItem(
      {
        chat_id: input.chatId,
        kind: input.kind,
        text: caption,
        meta: { filename: input.filename, mime: input.mime, size: input.size },
        blob_id: blobId,
        reply_to_id: null,
      },
      async (tx) => {
        const existing = await tx.get<Row>("SELECT * FROM blobs WHERE id = ?", [blobId]);
        if (existing) {
          out.blob = rowToBlob(existing);
          return;
        }
        const now = nowIso();
        const blob: Blob = {
          id: blobId,
          user_id: this.userId,
          sha256,
          r2_key: blobR2Key(this.userId, sha256),
          mime: input.mime,
          size: input.size,
          width: input.width ?? null,
          height: input.height ?? null,
          duration_ms: input.duration_ms ?? null,
          thumb_r2_key: null,
          status: "pending",
          version: 0,
          created_at: now,
          updated_at: now,
        };
        out.blob = blob;
        out.isNew = true;
        await insertRow(tx, "blobs", blob);
        await enqueue(tx, "blobs", "insert", blobId, pick(blob, INSERT_FIELDS.blobs));
      },
    );
    return { item, blob: out.blob!, blobIsNew: out.isNew };
  }

  async updateItem(id: Id, patch: Partial<Pick<Item, "text" | "starred" | "chat_id">>): Promise<void> {
    const data = pick(patch, ["text", "starred", "chat_id"]);
    if ("starred" in data) data.starred = !!data.starred;
    if (!Object.keys(data).length) return;
    await this.write(["items"], async (tx) => {
      await requireRow(tx, "items", id);
      if (typeof data.chat_id === "string") await requireRow(tx, "chats", data.chat_id);
      await updateRow(tx, "items", id, { ...data, updated_at: nowIso() });
      await enqueue(tx, "items", "update", id, data);
    });
  }

  async deleteItem(id: Id): Promise<void> {
    await this.softDelete("items", id);
  }

  /** Idempotent: deleting a missing or already deleted row does nothing. */
  private async softDelete(table: "chats" | "items", id: Id): Promise<void> {
    await this.write([table], async (tx) => {
      const row = await tx.get(`SELECT id FROM ${table} WHERE id = ? AND deleted_at IS NULL`, [id]);
      if (!row) return;
      const now = nowIso();
      await updateRow(tx, table, id, { deleted_at: now, updated_at: now });
      await enqueue(tx, table, "update", id, { deleted_at: now });
    });
  }

  // -------------------------------------------------------------------------
  // Reads
  // -------------------------------------------------------------------------

  async listChats(): Promise<ChatSummary[]> {
    await this.ensureOpen();
    const rows = await this.db.all<Row>(
      `SELECT c.*,
         (SELECT count(*) FROM items x WHERE x.chat_id = c.id AND x.deleted_at IS NULL) AS item_count,
         l.id AS l_id, l.kind AS l_kind, l.text AS l_text, l.meta AS l_meta, l.created_at AS l_created_at
       FROM chats c
       LEFT JOIN items l ON l.id = (
         SELECT y.id FROM items y WHERE y.chat_id = c.id AND y.deleted_at IS NULL
         ORDER BY y.created_at DESC, y.id DESC LIMIT 1)
       WHERE c.deleted_at IS NULL
       ORDER BY c.pinned DESC, coalesce(l.created_at, c.created_at) DESC, c.sort_key ASC, c.id DESC`,
    );
    return rows.map((r) => {
      const chat = rowToChat(r);
      const last = r.l_id
        ? (() => {
            const li = rowToItem({ id: r.l_id, kind: r.l_kind, text: r.l_text, meta: r.l_meta, created_at: r.l_created_at });
            return { id: li.id, kind: li.kind, text: li.text, meta: li.meta, created_at: li.created_at };
          })()
        : null;
      return {
        ...chat,
        item_count: Number(r.item_count ?? 0),
        last_item: last,
        last_activity_at: last?.created_at ?? chat.created_at,
      };
    });
  }

  async getChat(id: Id): Promise<Chat | null> {
    await this.ensureOpen();
    const r = await this.db.get<Row>("SELECT * FROM chats WHERE id = ? AND deleted_at IS NULL", [id]);
    return r ? rowToChat(r) : null;
  }

  async getItem(id: Id): Promise<Item | null> {
    await this.ensureOpen();
    const r = await this.db.get<Row>("SELECT * FROM items WHERE id = ? AND deleted_at IS NULL", [id]);
    return r ? rowToItem(r) : null;
  }

  async getBlob(id: Id): Promise<Blob | null> {
    await this.ensureOpen();
    const r = await this.db.get<Row>("SELECT * FROM blobs WHERE id = ?", [id]);
    return r ? rowToBlob(r) : null;
  }

  listItems(chatId: Id, opts?: { before?: Id; limit?: number }): Promise<Item[]> {
    return this.pageItems("i.chat_id = ?", [chatId], opts);
  }

  listItemsByKind(kinds: ItemKind[], opts?: { before?: Id; limit?: number }): Promise<Item[]> {
    if (!kinds.length) return Promise.resolve([]);
    return this.pageItems(`i.kind IN (${kinds.map(() => "?").join(", ")}) AND ${LIVE_CHAT}`, [...kinds], opts);
  }

  listStarred(opts?: { before?: Id; limit?: number }): Promise<Item[]> {
    return this.pageItems(`i.starred = 1 AND ${LIVE_CHAT}`, [], opts);
  }

  /** Newest first, paging back with `before` by (created_at, id). */
  private async pageItems(where: string, params: SqlValue[], opts?: { before?: Id; limit?: number }): Promise<Item[]> {
    await this.ensureOpen();
    let sql = `SELECT i.* FROM items i WHERE i.deleted_at IS NULL AND ${where}`;
    const p = [...params];
    if (opts?.before) {
      const anchor = await this.db.get<{ created_at: string; id: string }>(
        "SELECT created_at, id FROM items WHERE id = ?",
        [opts.before],
      );
      if (!anchor) return [];
      sql += " AND (i.created_at < ? OR (i.created_at = ? AND i.id < ?))";
      p.push(anchor.created_at, anchor.created_at, anchor.id);
    }
    sql += " ORDER BY i.created_at DESC, i.id DESC LIMIT ?";
    p.push(clampLimit(opts?.limit));
    const rows = await this.db.all<Row>(sql, p);
    return rows.map(rowToItem);
  }

  async search(query: string, opts?: { kinds?: ItemKind[]; chatId?: Id; limit?: number }): Promise<SearchResult[]> {
    await this.ensureOpen();
    const words = queryWords(query);
    if (!words.length) return [];
    const o = { kinds: opts?.kinds, chatId: opts?.chatId, limit: clampLimit(opts?.limit) };
    if (this.fts) {
      try {
        return await searchFts(this.db, words, o);
      } catch (e) {
        this.report(e);
      }
    }
    return searchLike(this.db, words, o);
  }

  // -------------------------------------------------------------------------
  // Local files (device-only bookkeeping, never synced)
  // -------------------------------------------------------------------------

  async setLocalFile(blobId: Id, file: { uri: string; thumbUri?: string | null; needsUpload: boolean }): Promise<void> {
    await this.ensureOpen();
    const thumb = file.thumbUri ?? null;
    const originalUploaded = file.needsUpload ? 0 : 1;
    const thumbUploaded = file.needsUpload && thumb ? 0 : 1;
    await this.lock.run(() =>
      this.db.transaction((tx) =>
        tx.run(
          `INSERT INTO local_files (blob_id, uri, thumb_uri, original_uploaded, thumb_uploaded, attempts, last_error, created_at)
           VALUES (?, ?, ?, ?, ?, 0, NULL, ?)
           ON CONFLICT(blob_id) DO UPDATE SET
             uri = excluded.uri,
             thumb_uri = coalesce(excluded.thumb_uri, local_files.thumb_uri),
             original_uploaded = max(local_files.original_uploaded, excluded.original_uploaded),
             thumb_uploaded = CASE WHEN excluded.thumb_uri IS NULL THEN local_files.thumb_uploaded
                                   ELSE max(local_files.thumb_uploaded, excluded.thumb_uploaded) END`,
          [blobId, file.uri, thumb, originalUploaded, thumbUploaded, nowIso()],
        ),
      ),
    );
  }

  async getLocalFile(blobId: Id): Promise<LocalFileRecord | null> {
    await this.ensureOpen();
    const r = await this.db.get<Row>("SELECT * FROM local_files WHERE blob_id = ?", [blobId]);
    return r ? rowToLocalFile(r) : null;
  }

  async updateLocalFile(
    blobId: Id,
    patch: Partial<Pick<LocalFileRecord, "uri" | "thumb_uri" | "original_uploaded" | "thumb_uploaded" | "attempts" | "last_error">>,
  ): Promise<void> {
    await this.ensureOpen();
    const data = pick(patch, ["uri", "thumb_uri", "original_uploaded", "thumb_uploaded", "attempts", "last_error"]);
    const cols = Object.keys(data);
    if (!cols.length) return;
    await this.lock.run(() =>
      this.db.transaction((tx) =>
        tx.run(`UPDATE local_files SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE blob_id = ?`, [
          ...cols.map((c) => toSqlValue(c, data[c])),
          blobId,
        ]),
      ),
    );
  }

  async listPendingUploads(): Promise<Array<{ blob: Blob; file: LocalFileRecord }>> {
    await this.ensureOpen();
    const rows = await this.db.all<Row>(
      `SELECT b.*, f.uri AS f_uri, f.thumb_uri AS f_thumb_uri, f.original_uploaded AS f_original_uploaded,
              f.thumb_uploaded AS f_thumb_uploaded, f.attempts AS f_attempts, f.last_error AS f_last_error
       FROM local_files f JOIN blobs b ON b.id = f.blob_id
       WHERE f.original_uploaded = 0 OR (f.thumb_uri IS NOT NULL AND f.thumb_uploaded = 0)
       ORDER BY f.created_at, f.rowid`,
    );
    return rows.map((r) => ({
      blob: rowToBlob(r),
      file: rowToLocalFile({
        blob_id: r.id,
        uri: r.f_uri,
        thumb_uri: r.f_thumb_uri,
        original_uploaded: r.f_original_uploaded,
        thumb_uploaded: r.f_thumb_uploaded,
        attempts: r.f_attempts,
        last_error: r.f_last_error,
      }),
    }));
  }

  // -------------------------------------------------------------------------
  // Sync loop: push, then pull. One round in flight; requests during it queue one more.
  // -------------------------------------------------------------------------

  private requestSync(): Promise<void> {
    if (!this.running || !this.online) return Promise.resolve();
    if (this.loop) {
      this.again = true;
      return this.loop;
    }
    const epoch = this.epoch;
    this.loop = (async () => {
      try {
        do {
          this.again = false;
          const ok = await this.round(epoch);
          if (!ok) break;
        } while (this.again && this.running && this.online && epoch === this.epoch);
      } finally {
        this.loop = null;
        // A request that arrived for a newer epoch (stop → start) while this loop wound down.
        if (epoch !== this.epoch && this.again) {
          this.again = false;
          void this.requestSync();
        }
      }
    })();
    return this.loop;
  }

  private async round(epoch: number): Promise<boolean> {
    this.clearTimer("retryTimer");
    this.setStatus({ state: "syncing" });
    try {
      await this.pushAll(epoch);
      await this.pullAll(epoch);
      if (epoch !== this.epoch) return false;
      this.backoffAttempt = 0;
      this.setStatus({ state: "idle", error: null, lastSyncedAt: Date.now(), initialSync: false });
      return true;
    } catch (e) {
      if (e instanceof Aborted || epoch !== this.epoch) return false;
      this.handleSyncError(e);
      return false;
    }
  }

  private handleSyncError(e: unknown): void {
    const message = errorMessage(e);
    if (e instanceof NetworkError) {
      this.setStatus({ state: "offline", error: message, initialSync: false });
      this.scheduleRetry();
      return;
    }
    if (e instanceof SignedOutError || (e instanceof HttpError && (e.status === 401 || e.status === 403))) {
      // Needs the app (sign in again); retried on the next write, poke, syncNow or foreground.
      this.setStatus({ state: "error", error: message, initialSync: false });
      return;
    }
    this.report(e);
    this.setStatus({ state: "error", error: message, initialSync: false });
    this.scheduleRetry();
  }

  private scheduleRetry(): void {
    if (!this.running || !this.online) return;
    this.clearTimer("retryTimer");
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.requestSync();
    }, this.backoff(this.backoffAttempt++));
  }

  private checkEpoch(epoch: number): void {
    if (epoch !== this.epoch) throw new Aborted();
  }

  private async pushAll(epoch: number): Promise<void> {
    let gaps = 0;
    for (;;) {
      this.checkEpoch(epoch);
      const rows = await this.db.all<{ id: number; tbl: string; op: string; row_id: string; data: string }>(
        "SELECT id, tbl, op, row_id, data FROM outbox ORDER BY id LIMIT ?",
        [this.t.pushBatchSize],
      );
      if (!rows.length) return;
      const mutations: Mutation[] = rows.map((r) => ({
        id: Number(r.id),
        table: r.tbl as SyncTable,
        op: r.op as Mutation["op"],
        row_id: r.row_id,
        data: JSON.parse(r.data) as Record<string, unknown>,
      }));
      let res: PushResponse;
      try {
        res = await postJson<PushResponse>(this.api, "/v1/sync/push", { client_id: this._clientId, mutations });
      } catch (e) {
        if (e instanceof HttpError && e.status === 409 && gaps < 3) {
          // mutation_gap. We always send from the oldest entry, so a second gap in a row means the
          // server lost our history (e.g. a restore): continue as a new client from mutation 1.
          gaps++;
          if (gaps >= 2) await this.renumberAsNewClient(epoch);
          continue;
        }
        throw e;
      }
      this.checkEpoch(epoch);
      const last = Number(res.last_mutation_id);
      if (!Number.isFinite(last) || last < mutations[0]!.id) {
        throw new Error(`push made no progress (last_mutation_id ${res.last_mutation_id})`);
      }
      await this.ack(last, epoch);
      gaps = 0;
    }
  }

  private async ack(lastMutationId: number, epoch: number): Promise<void> {
    await this.lock.run(() =>
      this.db.transaction(async (tx) => {
        this.checkEpoch(epoch);
        await tx.run("DELETE FROM outbox WHERE id <= ?", [lastMutationId]);
      }),
    );
    await this.refreshPending();
  }

  private async renumberAsNewClient(epoch: number): Promise<void> {
    const clientId = uuidv7();
    await this.lock.run(() =>
      this.db.transaction(async (tx) => {
        this.checkEpoch(epoch);
        const row = await tx.get<{ m: number | null }>("SELECT min(id) AS m FROM outbox");
        const shift = Number(row?.m ?? 1) - 1;
        await tx.run("UPDATE outbox SET id = -id");
        await tx.run("UPDATE outbox SET id = -id - ?", [shift]);
        await tx.run("UPDATE sqlite_sequence SET seq = (SELECT coalesce(max(id), 0) FROM outbox) WHERE name = 'outbox'");
        await setState(tx, "client_id", clientId);
      }),
    );
    this._clientId = clientId;
    this.report(new Error("push: repeated mutation_gap; continuing as a new client id"));
  }

  private async pullAll(epoch: number): Promise<void> {
    let resetDone = false;
    for (;;) {
      this.checkEpoch(epoch);
      const cursor = this.cursor;
      if (cursor === 0) this.setStatus({ initialSync: true });
      let res: PullResponse;
      try {
        res = await postJson<PullResponse>(this.api, "/v1/sync/pull", {
          client_id: this._clientId,
          cursor,
          limit: this.t.pullLimit,
        });
      } catch (e) {
        if (e instanceof HttpError && e.status === 409 && !resetDone) {
          // cursor_ahead (e.g. the server was restored): pull everything again, keep the outbox.
          resetDone = true;
          await this.resetCursor(epoch);
          continue;
        }
        throw e;
      }
      this.checkEpoch(epoch);
      await this.applyPull(res, epoch);
      if (!res.more) break;
      if (this.cursor <= cursor) throw new Error("pull made no progress");
    }
    this.setStatus({ initialSync: false });
  }

  private async resetCursor(epoch: number): Promise<void> {
    await this.lock.run(() =>
      this.db.transaction(async (tx) => {
        this.checkEpoch(epoch);
        // Server versions may now be lower than ours: let every pulled row replace the local one.
        for (const t of SYNC_TABLES) await tx.run(`UPDATE ${t} SET version = 0`);
        await setState(tx, "cursor", "0");
      }),
    );
    this.cursor = 0;
  }

  /** One page, one transaction: ack the outbox, upsert newer rows (unless pending), save the cursor. */
  private async applyPull(res: PullResponse, epoch: number): Promise<void> {
    const changed = new Set<SyncTable>();
    const next = Number(res.cursor);
    const newCursor = Number.isFinite(next) ? next : this.cursor;
    await this.lock.run(() =>
      this.db.transaction(async (tx) => {
        this.checkEpoch(epoch);
        const acked = Number(res.last_mutation_id);
        if (Number.isFinite(acked) && acked > 0) await tx.run("DELETE FROM outbox WHERE id <= ?", [acked]);
        const pendingRows = await tx.all<{ tbl: string; row_id: string }>("SELECT DISTINCT tbl, row_id FROM outbox");
        const pending = new Set(pendingRows.map((r) => `${r.tbl}:${r.row_id}`));
        for (const table of ["chats", "blobs", "items"] as const) {
          for (const row of (res[table] ?? []) as unknown as Row[]) {
            if (!row || typeof row.id !== "string") continue;
            if (pending.has(`${table}:${row.id}`)) continue;
            try {
              const r = await upsertServerRow(tx, table, row);
              if (r.changes > 0) changed.add(table);
            } catch (e) {
              // A malformed row must not block sync forever; the statement alone is rolled back.
              this.report(e);
            }
          }
        }
        await setState(tx, "cursor", String(newCursor));
      }),
    );
    this.cursor = newCursor;
    this.emitChange(changed);
    await this.refreshPending();
  }

  // -------------------------------------------------------------------------
  // Poke channel
  // -------------------------------------------------------------------------

  private wsUrl(): string {
    return `${this.api.baseUrl.replace(/^http/i, "ws")}/v1/sync/ws`;
  }

  private connect(): void {
    if (!this.running || !this.active || !this.online || this.ws || this.wsConnecting) return;
    const WS = this.api.WebSocket ?? (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
    if (!WS) return;
    this.clearTimer("wsRetryTimer");
    this.wsConnecting = true;
    const gen = ++this.wsGen;
    void (async () => {
      let token: string | null = null;
      try {
        token = await this.api.getToken();
      } catch (e) {
        this.report(e);
      }
      if (gen !== this.wsGen) return;
      this.wsConnecting = false;
      if (!this.running || !this.active || !this.online) return;
      if (!token) {
        this.scheduleReconnect();
        return;
      }
      let ws: WebSocket;
      try {
        ws = new WS(this.wsUrl(), [WS_PROTOCOL, token]);
      } catch (e) {
        this.report(e);
        this.scheduleReconnect();
        return;
      }
      this.ws = ws;
      ws.onopen = () => {
        if (gen !== this.wsGen) return;
        this.wsAttempt = 0;
        this.setStatus({ connected: true });
        this.pingTimer = setInterval(() => {
          if (ws.readyState === WS_OPEN) {
            try {
              ws.send("ping");
            } catch {
              // close follows
            }
          }
        }, this.t.pingIntervalMs);
        // Pokes may have been missed while disconnected.
        if (this.wsOpenedOnce) void this.requestSync();
        this.wsOpenedOnce = true;
      };
      ws.onmessage = (ev: MessageEvent) => {
        if (gen !== this.wsGen) return;
        this.onSocketMessage(ev.data);
      };
      ws.onclose = () => {
        if (gen !== this.wsGen) return;
        this.ws = null;
        this.clearPing();
        this.setStatus({ connected: false });
        this.scheduleReconnect();
      };
      ws.onerror = () => {
        // onclose follows.
      };
    })();
  }

  private onSocketMessage(data: unknown): void {
    if (typeof data !== "string" || data === "pong") return;
    let msg: { type?: unknown; version?: unknown };
    try {
      msg = JSON.parse(data) as typeof msg;
    } catch {
      return;
    }
    if (msg?.type === "poke" && Number(msg.version) > this.cursor) void this.requestSync();
  }

  private scheduleReconnect(): void {
    if (!this.running || !this.active || !this.online) return;
    this.clearTimer("wsRetryTimer");
    this.wsRetryTimer = setTimeout(() => {
      this.wsRetryTimer = null;
      this.connect();
    }, this.backoff(this.wsAttempt++));
  }

  private clearPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  private disconnect(): void {
    this.wsGen++;
    this.wsConnecting = false;
    this.clearTimer("wsRetryTimer");
    this.clearPing();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
    this.setStatus({ connected: false });
  }
}

/** Items whose chat is not soft-deleted (cross-chat views hide a deleted chat's items). */
const LIVE_CHAT = "NOT EXISTS (SELECT 1 FROM chats dc WHERE dc.id = i.chat_id AND dc.deleted_at IS NOT NULL)";

async function setState(tx: LocalDbExecutor, key: string, value: string): Promise<void> {
  await tx.run(
    "INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [key, value],
  );
}

async function enqueue(
  tx: LocalDbExecutor,
  table: SyncTable,
  op: Mutation["op"],
  rowId: Id,
  data: Record<string, unknown>,
): Promise<void> {
  await tx.run("INSERT INTO outbox (tbl, op, row_id, data) VALUES (?, ?, ?, ?)", [table, op, rowId, JSON.stringify(data)]);
}

async function requireRow(tx: LocalDbExecutor, table: "chats" | "items", id: Id): Promise<void> {
  const row = await tx.get(`SELECT id FROM ${table} WHERE id = ? AND deleted_at IS NULL`, [id]);
  if (!row) throw new Error(`${table === "chats" ? "chat" : "item"} ${id} not found`);
}

function rowToLocalFile(r: Row): LocalFileRecord {
  const b = (v: unknown) => v === 1 || v === true || v === "1";
  return {
    blob_id: String(r.blob_id),
    uri: String(r.uri),
    thumb_uri: r.thumb_uri == null ? null : String(r.thumb_uri),
    original_uploaded: b(r.original_uploaded),
    thumb_uploaded: b(r.thumb_uploaded),
    attempts: Number(r.attempts ?? 0),
    last_error: r.last_error == null ? null : String(r.last_error),
  };
}
