// Contract for the client sync engine (docs/ARCHITECTURE.md, "Sync protocol" → device state).
// The engine lives in packages/core/src/client and is platform-agnostic: each platform passes a
// LocalDb adapter (expo-sqlite on iOS/Android/web, bun:sqlite in tests, tauri-plugin-sql if needed)
// and the UI talks only to ChatDriveClient.
//
// This file is the agreed interface between the engine and the app. Change it only together with
// both sides.

import type { Blob, Chat, Id, Item, ItemKind, SyncTable } from "../index";

// ---------------------------------------------------------------------------
// Local database adapter
// ---------------------------------------------------------------------------

export type SqlValue = string | number | null | Uint8Array;

export interface RunResult {
  changes: number;
  lastInsertRowId: number;
}

/** Minimal async SQLite interface. Implementations must support FTS5 and JSON functions. */
export interface LocalDbExecutor {
  /** Run one or more statements without parameters (DDL, PRAGMAs). */
  exec(sql: string): Promise<void>;
  run(sql: string, params?: SqlValue[]): Promise<RunResult>;
  all<T = Record<string, unknown>>(sql: string, params?: SqlValue[]): Promise<T[]>;
  get<T = Record<string, unknown>>(sql: string, params?: SqlValue[]): Promise<T | null>;
}

export interface LocalDb extends LocalDbExecutor {
  /**
   * Run fn inside one exclusive write transaction: commit if it resolves, roll back if it throws.
   * All statements for the transaction must go through `tx`, never the outer db.
   */
  transaction<T>(fn: (tx: LocalDbExecutor) => Promise<T>): Promise<T>;
  close?(): Promise<void>;
}

// ---------------------------------------------------------------------------
// Network
// ---------------------------------------------------------------------------

export interface ApiOptions {
  /** e.g. http://localhost:8787 or https://api.chatdrive.app; no trailing slash. */
  baseUrl: string;
  /** Returns the current Neon Auth JWT, refreshing it if needed; null when signed out. */
  getToken: () => Promise<string | null>;
  fetch?: typeof fetch;
  /** WebSocket constructor; defaults to globalThis.WebSocket. */
  WebSocket?: typeof WebSocket;
}

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

export interface ClientOptions {
  db: LocalDb;
  api: ApiOptions;
  /** Signed-in user's id (JWT sub). If the local db belongs to another user, it is wiped. */
  userId: string;
  /** Shown as "sent from …" on items. */
  deviceName?: string;
  /** Called on unexpected background errors (logging only). */
  onError?: (error: unknown) => void;
}

export type SyncState = "idle" | "syncing" | "offline" | "error";

export interface SyncStatus {
  state: SyncState;
  /** Outbox entries not yet acknowledged by the server. */
  pending: number;
  /** WebSocket poke channel is open. */
  connected: boolean;
  /** true while the first full sync (cursor 0) is still paging. */
  initialSync: boolean;
  lastSyncedAt: number | null;
  error: string | null;
}

/** A chat with what the chat list shows. */
export interface ChatSummary extends Chat {
  item_count: number;
  last_item: Pick<Item, "id" | "kind" | "text" | "meta" | "created_at"> | null;
  /** created_at of the last item, or the chat's created_at; for sorting. */
  last_activity_at: string;
}

export interface SearchResult {
  item: Item;
  chat: Pick<Chat, "id" | "title" | "emoji" | "color">;
  /** Text with matches wrapped in [[ and ]], from FTS5 snippet(). */
  snippet: string;
}

export interface NewBlobInput {
  chatId: Id;
  kind: Extract<ItemKind, "image" | "video" | "audio" | "file">;
  sha256: string;
  mime: string;
  size: number;
  filename: string;
  width?: number | null;
  height?: number | null;
  duration_ms?: number | null;
  caption?: string | null;
}

export interface LocalFileRecord {
  blob_id: Id;
  /** Where this device has the bytes (file://, content://, blob:, opfs path…). */
  uri: string;
  thumb_uri: string | null;
  original_uploaded: boolean;
  /** true when there is no thumbnail to upload. */
  thumb_uploaded: boolean;
  attempts: number;
  last_error: string | null;
}

export type ChangeListener = (tables: SyncTable[]) => void;

export interface ChatDriveClient {
  readonly userId: string;
  readonly clientId: string;

  /** Open/migrate the db, then start syncing (pull, push, WebSocket). Safe to call once. */
  start(): Promise<void>;
  /** Stop timers and close the socket. The db stays open. */
  stop(): void;
  /** Push the outbox, then pull until up to date. */
  syncNow(): Promise<void>;
  /** Hint from the platform: app went to background/foreground or network changed. */
  setActive(active: boolean): void;
  setOnline(online: boolean): void;

  /** Fires after any local write or applied pull, with the tables that changed. */
  onChange(listener: ChangeListener): () => void;
  onStatus(listener: (status: SyncStatus) => void): () => void;
  getStatus(): SyncStatus;

  // Writes: each is one SQLite transaction (row + outbox entry), then a push is scheduled.
  createChat(input: { title: string; emoji?: string | null; color?: string | null }): Promise<Chat>;
  updateChat(id: Id, patch: Partial<Pick<Chat, "title" | "emoji" | "color" | "pinned" | "sort_key">>): Promise<void>;
  deleteChat(id: Id): Promise<void>;
  /** Text message; a message that is just a URL becomes kind "link" with meta.url. */
  sendText(chatId: Id, text: string, opts?: { replyToId?: Id | null }): Promise<Item>;
  /** Inserts (or reuses) the blob row and the item row. Uploading bytes is the platform's job. */
  addBlobItem(input: NewBlobInput): Promise<{ item: Item; blob: Blob; blobIsNew: boolean }>;
  updateItem(id: Id, patch: Partial<Pick<Item, "text" | "starred" | "chat_id">>): Promise<void>;
  deleteItem(id: Id): Promise<void>;

  // Reads (local SQLite only). Soft-deleted rows are never returned.
  listChats(): Promise<ChatSummary[]>;
  getChat(id: Id): Promise<Chat | null>;
  /** Newest first. `before` is an item id for paging back. */
  listItems(chatId: Id, opts?: { before?: Id; limit?: number }): Promise<Item[]>;
  getItem(id: Id): Promise<Item | null>;
  getBlob(id: Id): Promise<Blob | null>;
  /** Items across all chats by kind, newest first ("all links", "all photos"). */
  listItemsByKind(kinds: ItemKind[], opts?: { before?: Id; limit?: number }): Promise<Item[]>;
  listStarred(opts?: { before?: Id; limit?: number }): Promise<Item[]>;
  /** FTS5 search over item text, link titles/urls and filenames. */
  search(query: string, opts?: { kinds?: ItemKind[]; chatId?: Id; limit?: number }): Promise<SearchResult[]>;

  // Local files and upload bookkeeping (a local-only table, never synced or pushed).
  /** Remember where this device has a blob's bytes (and an optional generated thumbnail). */
  setLocalFile(blobId: Id, file: { uri: string; thumbUri?: string | null; needsUpload: boolean }): Promise<void>;
  getLocalFile(blobId: Id): Promise<LocalFileRecord | null>;
  updateLocalFile(
    blobId: Id,
    patch: Partial<Pick<LocalFileRecord, "uri" | "thumb_uri" | "original_uploaded" | "thumb_uploaded" | "attempts" | "last_error">>,
  ): Promise<void>;
  /** Local files whose original (or thumbnail, if one exists) is not uploaded yet, oldest first. */
  listPendingUploads(): Promise<Array<{ blob: Blob; file: LocalFileRecord }>>;

  /** Sign-out: stop, then delete all local rows, the outbox and the cursor. */
  wipe(): Promise<void>;
}
