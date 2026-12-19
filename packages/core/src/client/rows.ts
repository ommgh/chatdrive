// Mapping between core domain types and SQLite rows: booleans as INTEGER 0/1, meta as JSON TEXT,
// timestamps normalized to ISO-8601 UTC with milliseconds (so text order = time order), and
// numbers that Postgres may send as strings (bigint) turned into numbers.

import type { Blob, Chat, Item, SyncTable } from "../index";
import type { LocalDbExecutor, RunResult, SqlValue } from "./types";

export const COLUMNS = {
  chats: ["id", "user_id", "title", "emoji", "color", "pinned", "sort_key", "version", "created_at", "updated_at", "deleted_at"],
  items: [
    "id", "user_id", "chat_id", "kind", "text", "meta", "blob_id", "reply_to_id", "starred", "device_id",
    "version", "created_at", "updated_at", "deleted_at",
  ],
  blobs: [
    "id", "user_id", "sha256", "r2_key", "mime", "size", "width", "height", "duration_ms", "thumb_r2_key",
    "status", "version", "created_at", "updated_at",
  ],
} as const satisfies Record<SyncTable, readonly string[]>;

/** Columns a device sends in an insert mutation (row_id carries the id; server-owned columns never go). */
export const INSERT_FIELDS = {
  chats: ["title", "emoji", "color", "pinned", "sort_key", "created_at"],
  items: ["chat_id", "kind", "text", "meta", "blob_id", "reply_to_id", "starred", "device_id", "created_at"],
  blobs: ["sha256", "mime", "size", "width", "height", "duration_ms", "created_at"],
} as const satisfies Record<SyncTable, readonly string[]>;

const BOOL_COLS = new Set(["pinned", "starred", "original_uploaded", "thumb_uploaded"]);
const TS_COLS = new Set(["created_at", "updated_at", "deleted_at"]);
const NUM_COLS = new Set(["version", "size", "width", "height", "duration_ms", "attempts"]);

const TS_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?\s*(Z|[+-]\d{2}(?::?\d{2})?)?$/i;

/** Any timestamp the server or a device may produce → "YYYY-MM-DDTHH:mm:ss.sssZ". */
export function normalizeTimestamp(v: unknown): string | null {
  if (v === null || v === undefined || v === "") return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  if (typeof v === "number") return new Date(v).toISOString();
  const s = String(v).trim();
  const m = TS_RE.exec(s);
  if (m) {
    const ms = m[7] ? Number((m[7] + "00").slice(0, 3)) : 0;
    let t = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, m[6] ? +m[6] : 0, ms);
    const tz = m[8];
    if (tz && tz.toUpperCase() !== "Z") {
      const sign = tz[0] === "-" ? -1 : 1;
      const d = tz.slice(1).replace(":", "");
      const minutes = Number(d.slice(0, 2)) * 60 + (d.length > 2 ? Number(d.slice(2, 4)) : 0);
      t -= sign * minutes * 60_000;
    }
    return new Date(t).toISOString();
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s : d.toISOString();
}

function truthy(v: unknown): boolean {
  return v === true || v === 1 || v === "1" || v === "t" || v === "true";
}

/** One column value → SQLite value. */
export function toSqlValue(col: string, v: unknown): SqlValue {
  if (v === undefined || v === null) return null;
  if (BOOL_COLS.has(col)) return truthy(v) ? 1 : 0;
  if (col === "meta") {
    if (typeof v === "string") {
      try {
        JSON.parse(v);
        return v;
      } catch {
        return JSON.stringify(v);
      }
    }
    return JSON.stringify(v);
  }
  if (TS_COLS.has(col)) return normalizeTimestamp(v);
  if (NUM_COLS.has(col)) {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  if (typeof v === "string" || typeof v === "number" || v instanceof Uint8Array) return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  return String(v);
}

function parseMeta(v: unknown): Record<string, unknown> | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "object") return v as Record<string, unknown>;
  try {
    const parsed = JSON.parse(String(v));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const str = (v: unknown): string => (v === null || v === undefined ? "" : String(v));
const strOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const num = (v: unknown): number => Number(v ?? 0);
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

type Row = Record<string, unknown>;

export function rowToChat(r: Row): Chat {
  return {
    id: str(r.id),
    user_id: str(r.user_id),
    title: str(r.title),
    emoji: strOrNull(r.emoji),
    color: strOrNull(r.color),
    pinned: truthy(r.pinned),
    sort_key: str(r.sort_key),
    version: num(r.version),
    created_at: str(r.created_at),
    updated_at: str(r.updated_at),
    deleted_at: strOrNull(r.deleted_at),
  };
}

export function rowToItem(r: Row): Item {
  return {
    id: str(r.id),
    user_id: str(r.user_id),
    chat_id: str(r.chat_id),
    kind: str(r.kind) as Item["kind"],
    text: strOrNull(r.text),
    meta: parseMeta(r.meta),
    blob_id: strOrNull(r.blob_id),
    reply_to_id: strOrNull(r.reply_to_id),
    starred: truthy(r.starred),
    device_id: strOrNull(r.device_id),
    version: num(r.version),
    created_at: str(r.created_at),
    updated_at: str(r.updated_at),
    deleted_at: strOrNull(r.deleted_at),
  };
}

export function rowToBlob(r: Row): Blob {
  return {
    id: str(r.id),
    user_id: str(r.user_id),
    sha256: str(r.sha256),
    r2_key: str(r.r2_key),
    mime: str(r.mime),
    size: num(r.size),
    width: numOrNull(r.width),
    height: numOrNull(r.height),
    duration_ms: numOrNull(r.duration_ms),
    thumb_r2_key: strOrNull(r.thumb_r2_key),
    status: str(r.status) as Blob["status"],
    version: num(r.version),
    created_at: str(r.created_at),
    updated_at: str(r.updated_at),
  };
}

export function insertRow(tx: LocalDbExecutor, table: SyncTable, row: object): Promise<RunResult> {
  const cols = COLUMNS[table];
  const r = row as Row;
  return tx.run(
    `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`,
    cols.map((c) => toSqlValue(c, r[c])),
  );
}

/** Insert or replace a server row, only if its version is newer than the local one. */
export function upsertServerRow(tx: LocalDbExecutor, table: SyncTable, row: object): Promise<RunResult> {
  const cols = COLUMNS[table];
  const r = row as Row;
  const set = cols.filter((c) => c !== "id").map((c) => `${c} = excluded.${c}`);
  return tx.run(
    `INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})
     ON CONFLICT(id) DO UPDATE SET ${set.join(", ")} WHERE excluded.version > ${table}.version`,
    cols.map((c) => toSqlValue(c, r[c])),
  );
}

export function updateRow(tx: LocalDbExecutor, table: string, id: string, patch: Row): Promise<RunResult> {
  const cols = Object.keys(patch);
  return tx.run(
    `UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`,
    [...cols.map((c) => toSqlValue(c, patch[c])), id],
  );
}

export function pick(row: object, fields: readonly string[]): Record<string, unknown> {
  const r = row as Row;
  const out: Record<string, unknown> = {};
  for (const f of fields) if (r[f] !== undefined) out[f] = r[f];
  return out;
}
