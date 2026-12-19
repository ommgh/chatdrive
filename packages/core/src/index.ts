// Shared domain types and the sync protocol for Chat Drive. Keep these in step with
// services/api/migrations/*.sql: Postgres is the source of truth and each device
// holds a SQLite copy of the same tables, kept in step by our own push/pull sync.
// See docs/ARCHITECTURE.md, "Sync protocol".

/** UUIDv7, generated on the device so items can be created offline and sort by time. */
export type Id = string;

/** ISO-8601 timestamp string. */
export type Timestamp = string;

export const ITEM_KINDS = ["text", "link", "image", "video", "audio", "file"] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

export const BLOB_STATUSES = ["pending", "uploaded", "ready", "failed"] as const;
export type BlobStatus = (typeof BLOB_STATUSES)[number];

/** A "chat" is a folder you send things to. */
export interface Chat {
  id: Id;
  user_id: Id;
  title: string;
  emoji: string | null;
  color: string | null;
  pinned: boolean;
  /** Fractional index string for manual ordering. */
  sort_key: string;
  /** Per-user sync version, set by the server on every write. Clients never set it. */
  version: number;
  created_at: Timestamp;
  updated_at: Timestamp;
  /** Soft delete, so deletions sync to other devices. */
  deleted_at: Timestamp | null;
}

/** Link preview data, stored in items.meta for kind = "link". */
export interface LinkMeta {
  url: string;
  title?: string;
  description?: string;
  site_name?: string;
  favicon_url?: string;
  /** Preview image copied into R2, so it keeps working if the site removes it. */
  image_blob_id?: Id;
}

/** One message in a chat. Whatever its kind, it is one row; file bytes live in R2. */
export interface Item {
  id: Id;
  user_id: Id;
  chat_id: Id;
  kind: ItemKind;
  /** Message text, or a caption for media and files. */
  text: string | null;
  /** Data that depends on the kind (LinkMeta for links, original filename for files, and so on). */
  meta: Record<string, unknown> | null;
  blob_id: Id | null;
  reply_to_id: Id | null;
  starred: boolean;
  /** The device that created it (shown as "sent from laptop" and similar). */
  device_id: string | null;
  version: number;
  created_at: Timestamp;
  updated_at: Timestamp;
  deleted_at: Timestamp | null;
}

/** File bytes in R2, identified by content hash so the same file is stored once. id = UUIDv5 of `${user_id}:${sha256}`. */
export interface Blob {
  id: Id;
  user_id: Id;
  sha256: string;
  r2_key: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  thumb_r2_key: string | null;
  status: BlobStatus;
  version: number;
  created_at: Timestamp;
  updated_at: Timestamp;
}

// ---------------------------------------------------------------------------
// Sync protocol (docs/ARCHITECTURE.md, "Sync protocol")
// ---------------------------------------------------------------------------

export const SYNC_TABLES = ["chats", "items", "blobs"] as const;
export type SyncTable = (typeof SYNC_TABLES)[number];

/** Columns the server always owns. A client value for these is ignored. */
export const SERVER_OWNED_COLUMNS = ["user_id", "version", "updated_at"] as const;

/**
 * One local write, queued in the device's outbox and replayed on the server in order.
 * insert: create a row with a client-generated UUIDv7 (ignored if the id already exists).
 * update: last-write-wins patch of the given columns. Deleting is an update that sets deleted_at.
 */
export interface Mutation {
  /** Increases by 1 per client; makes push idempotent. */
  id: number;
  table: SyncTable;
  op: "insert" | "update";
  row_id: Id;
  data: Record<string, unknown>;
}

export interface PushRequest {
  /** Stable per installation, generated on first launch. */
  client_id: string;
  mutations: Mutation[];
}

export interface PushResponse {
  /** Highest mutation id the server has applied for this client; the device drops those from its outbox. */
  last_mutation_id: number;
}

export interface PullRequest {
  client_id: string;
  /** Highest version the device has applied; 0 on a fresh install. */
  cursor: number;
  limit?: number;
}

export interface PullResponse {
  /** The new cursor: the highest version in this page. */
  cursor: number;
  /** Lets the device drop outbox entries that another tab or device already acknowledged. */
  last_mutation_id: number;
  chats: Chat[];
  items: Item[];
  blobs: Blob[];
  /** true when more rows are waiting: pull again with the new cursor. */
  more: boolean;
}

/** Sent by the per-user Durable Object over WebSocket when there are new changes to pull. */
export interface PokeMessage {
  type: "poke";
  version: number;
}
