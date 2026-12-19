import type { Blob, Chat, Item } from "@chatdrive/core";

// Column lists for reading rows back to devices, and serializers that turn pg values into the
// exact shapes in packages/core (bigints as numbers, timestamps as ISO strings). items.search
// (tsvector) is server-only and never selected.

export const CHAT_COLUMNS =
  "id, user_id, title, emoji, color, pinned, sort_key, version, created_at, updated_at, deleted_at";
export const ITEM_COLUMNS =
  "id, user_id, chat_id, kind, text, meta, blob_id, reply_to_id, starred, device_id, version, created_at, updated_at, deleted_at";
export const BLOB_COLUMNS =
  "id, user_id, sha256, r2_key, mime, size, width, height, duration_ms, thumb_r2_key, status, version, created_at, updated_at";

type Row = Record<string, unknown>;

function ts(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  return new Date(String(v)).toISOString();
}
function tsOrNull(v: unknown): string | null {
  return v == null ? null : ts(v);
}
function num(v: unknown): number {
  return typeof v === "number" ? v : Number(v);
}
function numOrNull(v: unknown): number | null {
  return v == null ? null : num(v);
}
function strOrNull(v: unknown): string | null {
  return v == null ? null : String(v);
}
function json(v: unknown): Record<string, unknown> | null {
  if (v == null) return null;
  if (typeof v === "string") return JSON.parse(v) as Record<string, unknown>;
  return v as Record<string, unknown>;
}

export function toChat(r: Row): Chat {
  return {
    id: String(r.id),
    user_id: String(r.user_id),
    title: String(r.title),
    emoji: strOrNull(r.emoji),
    color: strOrNull(r.color),
    pinned: r.pinned === true,
    sort_key: String(r.sort_key),
    version: num(r.version),
    created_at: ts(r.created_at),
    updated_at: ts(r.updated_at),
    deleted_at: tsOrNull(r.deleted_at),
  };
}

export function toItem(r: Row): Item {
  return {
    id: String(r.id),
    user_id: String(r.user_id),
    chat_id: String(r.chat_id),
    kind: r.kind as Item["kind"],
    text: strOrNull(r.text),
    meta: json(r.meta),
    blob_id: strOrNull(r.blob_id),
    reply_to_id: strOrNull(r.reply_to_id),
    starred: r.starred === true,
    device_id: strOrNull(r.device_id),
    version: num(r.version),
    created_at: ts(r.created_at),
    updated_at: ts(r.updated_at),
    deleted_at: tsOrNull(r.deleted_at),
  };
}

export function toBlob(r: Row): Blob {
  return {
    id: String(r.id),
    user_id: String(r.user_id),
    sha256: String(r.sha256),
    r2_key: String(r.r2_key),
    mime: String(r.mime),
    size: num(r.size),
    width: numOrNull(r.width),
    height: numOrNull(r.height),
    duration_ms: numOrNull(r.duration_ms),
    thumb_r2_key: strOrNull(r.thumb_r2_key),
    status: r.status as Blob["status"],
    version: num(r.version),
    created_at: ts(r.created_at),
    updated_at: ts(r.updated_at),
  };
}
