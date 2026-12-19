// Local SQLite schema. Mirrors services/api/migrations/*.sql for chats, items and blobs, plus the
// device-only tables: outbox, sync_state and local_files. Versioned with PRAGMA user_version;
// every statement is executed on its own (some adapters can't run several per call).
//
// FTS5 is optional: created after the migrations if the SQLite build has it. Without it, search
// falls back to LIKE (see search.ts).

import type { LocalDb, LocalDbExecutor } from "./types";

const MIGRATIONS: string[][] = [
  // 1: initial schema
  [
    `CREATE TABLE chats (
      id          TEXT PRIMARY KEY,
      user_id     TEXT NOT NULL,
      title       TEXT NOT NULL,
      emoji       TEXT,
      color       TEXT,
      pinned      INTEGER NOT NULL DEFAULT 0,
      sort_key    TEXT NOT NULL,
      version     INTEGER NOT NULL DEFAULT 0,
      created_at  TEXT NOT NULL,
      updated_at  TEXT NOT NULL,
      deleted_at  TEXT
    )`,
    // seq is local only: a stable integer rowid for the FTS table (a TEXT primary key's implicit
    // rowid can change on VACUUM).
    `CREATE TABLE items (
      seq          INTEGER PRIMARY KEY,
      id           TEXT NOT NULL UNIQUE,
      user_id      TEXT NOT NULL,
      chat_id      TEXT NOT NULL,
      kind         TEXT NOT NULL,
      text         TEXT,
      meta         TEXT,
      blob_id      TEXT,
      reply_to_id  TEXT,
      starred      INTEGER NOT NULL DEFAULT 0,
      device_id    TEXT,
      version      INTEGER NOT NULL DEFAULT 0,
      created_at   TEXT NOT NULL,
      updated_at   TEXT NOT NULL,
      deleted_at   TEXT
    )`,
    `CREATE INDEX items_chat_created_idx ON items (chat_id, created_at, id)`,
    `CREATE INDEX items_kind_created_idx ON items (kind, created_at, id)`,
    `CREATE INDEX items_starred_idx ON items (created_at, id) WHERE starred = 1`,
    `CREATE INDEX items_blob_idx ON items (blob_id)`,
    `CREATE TABLE blobs (
      id            TEXT PRIMARY KEY,
      user_id       TEXT NOT NULL,
      sha256        TEXT NOT NULL,
      r2_key        TEXT NOT NULL,
      mime          TEXT NOT NULL,
      size          INTEGER NOT NULL,
      width         INTEGER,
      height        INTEGER,
      duration_ms   INTEGER,
      thumb_r2_key  TEXT,
      status        TEXT NOT NULL DEFAULT 'pending',
      version       INTEGER NOT NULL DEFAULT 0,
      created_at    TEXT NOT NULL,
      updated_at    TEXT NOT NULL
    )`,
    // The outbox id is the mutation id. AUTOINCREMENT: ids are never reused, even after deletes.
    `CREATE TABLE outbox (
      id      INTEGER PRIMARY KEY AUTOINCREMENT,
      tbl     TEXT NOT NULL,
      op      TEXT NOT NULL,
      row_id  TEXT NOT NULL,
      data    TEXT NOT NULL
    )`,
    `CREATE INDEX outbox_row_idx ON outbox (tbl, row_id)`,
    `CREATE TABLE sync_state (key TEXT PRIMARY KEY, value TEXT)`,
    `CREATE TABLE local_files (
      blob_id            TEXT PRIMARY KEY,
      uri                TEXT NOT NULL,
      thumb_uri          TEXT,
      original_uploaded  INTEGER NOT NULL DEFAULT 0,
      thumb_uploaded     INTEGER NOT NULL DEFAULT 1,
      attempts           INTEGER NOT NULL DEFAULT 0,
      last_error         TEXT,
      created_at         TEXT NOT NULL
    )`,
  ],
];

export const SCHEMA_VERSION = MIGRATIONS.length;

export async function migrate(db: LocalDb): Promise<void> {
  const row = await db.get<{ user_version: number }>("PRAGMA user_version");
  const current = Number(row?.user_version ?? 0);
  if (current >= MIGRATIONS.length) return;
  await db.transaction(async (tx) => {
    for (let v = current; v < MIGRATIONS.length; v++) {
      for (const stmt of MIGRATIONS[v]!) await tx.exec(stmt);
    }
    await tx.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
  });
}

const FTS_FIELDS = (p: "new" | "old") =>
  [
    `coalesce(${p}.text, '')`,
    `coalesce(json_extract(${p}.meta, '$.title'), '')`,
    `coalesce(json_extract(${p}.meta, '$.description'), '')`,
    `coalesce(json_extract(${p}.meta, '$.url'), '')`,
    `coalesce(json_extract(${p}.meta, '$.site_name'), '')`,
    `coalesce(json_extract(${p}.meta, '$.filename'), '')`,
  ].join(", ");

const FTS_COLS = "rowid, text, title, description, url, site_name, filename";

const FTS_DDL = [
  `CREATE VIRTUAL TABLE items_fts USING fts5(text, title, description, url, site_name, filename, tokenize = 'unicode61')`,
  `CREATE TRIGGER items_fts_ai AFTER INSERT ON items BEGIN
     INSERT INTO items_fts (${FTS_COLS}) VALUES (new.seq, ${FTS_FIELDS("new")});
   END`,
  `CREATE TRIGGER items_fts_ad AFTER DELETE ON items BEGIN
     DELETE FROM items_fts WHERE rowid = old.seq;
   END`,
  `CREATE TRIGGER items_fts_au AFTER UPDATE OF text, meta ON items
   WHEN old.text IS NOT new.text OR old.meta IS NOT new.meta BEGIN
     DELETE FROM items_fts WHERE rowid = old.seq;
     INSERT INTO items_fts (${FTS_COLS}) VALUES (new.seq, ${FTS_FIELDS("new")});
   END`,
  `INSERT INTO items_fts (${FTS_COLS}) SELECT seq, ${FTS_FIELDS("new").replace(/new\./g, "")} FROM items`,
];

/**
 * Make sure the FTS5 index and its triggers exist. Returns false when this SQLite build has no
 * FTS5 (search then uses LIKE). The triggers keep the index in step with every write to items,
 * local or pulled.
 */
export async function ensureFts(db: LocalDb): Promise<boolean> {
  const existing = await db.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'items_fts'");
  if (existing) return true;
  try {
    await db.transaction(async (tx: LocalDbExecutor) => {
      for (const stmt of FTS_DDL) await tx.exec(stmt);
    });
    return true;
  } catch {
    return false;
  }
}
