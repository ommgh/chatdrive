import {
  blobIdFor,
  blobR2Key,
  isUuid,
  ITEM_KINDS,
  SYNC_TABLES,
  type Mutation,
  type PushRequest,
  type SyncTable,
} from "@chatdrive/core";
import { InvalidMutation, SyncError } from "./errors";

// POST /v1/sync/push, per docs/ARCHITECTURE.md "Sync protocol".
// The Worker validates each mutation here (allowlists, types, sizes, blob ids), then applies the
// whole push in ONE round trip through the sync_apply_push SQL function
// (migrations/0003_sync_push.sql): client lock, idempotency and gap check, per-mutation
// savepoints, ownership checks, last_mutation_id. One round trip matters: Neon is ~75 ms away
// from the edge, and a statement-per-mutation push of 100 entries would take many seconds.

export const MAX_MUTATIONS_PER_PUSH = 1000;
const MAX_CLIENT_ID = 200;
/** A created_at later than now + this is clamped to now. */
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

export interface PushResult {
  /** Highest mutation id applied (or skipped as invalid) for this client. */
  last_mutation_id: number;
  /** The user's sync version after this push (0 if the user has never written). */
  version: number;
  /** true when at least one row was inserted or updated, i.e. devices should be poked. */
  changed: boolean;
  /** Ids of kind = 'link' items this push inserted; the caller unfurls them after commit. */
  insertedLinkItemIds: string[];
  applied: number;
  invalid: number;
}

// ---------------------------------------------------------------------------
// Request shape
// ---------------------------------------------------------------------------

/** A mutation whose id is valid; everything else is checked per mutation (invalid → skipped). */
type RawMutation = { id: number } & Record<string, unknown>;

export interface ParsedPush {
  client_id: string;
  mutations: RawMutation[];
}

/** Checks the envelope. Throws SyncError(400) if the request can't be processed at all. */
export function parsePushRequest(body: unknown): ParsedPush {
  if (!isObject(body)) throw bad("body must be a JSON object");
  const { client_id, mutations } = body as Partial<PushRequest>;
  if (typeof client_id !== "string" || !client_id || client_id.length > MAX_CLIENT_ID || !storable(client_id)) {
    throw bad("client_id must be a non-empty string");
  }
  if (!Array.isArray(mutations)) throw bad("mutations must be an array");
  if (mutations.length > MAX_MUTATIONS_PER_PUSH) {
    throw bad(`at most ${MAX_MUTATIONS_PER_PUSH} mutations per push`);
  }
  let prev = 0;
  for (const m of mutations) {
    if (!isObject(m)) throw bad("each mutation must be an object");
    const id = (m as { id?: unknown }).id;
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id < 1) {
      throw bad("mutation ids must be positive integers");
    }
    if (id <= prev) throw bad("mutation ids must be strictly increasing");
    prev = id;
  }
  return { client_id, mutations: mutations as unknown as RawMutation[] };
}

function bad(message: string) {
  return new SyncError(400, "bad_request", message);
}

// ---------------------------------------------------------------------------
// Column allowlists and validators
// ---------------------------------------------------------------------------

type Validator = (v: unknown, col: string) => unknown;

// Postgres text and jsonb reject NUL and unpaired UTF-16 surrogates. They must be caught here:
// inside the jsonb payload of sync_apply_push they would fail the whole push, not one mutation.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
function storable(s: string): boolean {
  return !s.includes("\u0000") && !LONE_SURROGATE.test(s);
}
function storableJson(v: unknown): boolean {
  if (typeof v === "string") return storable(v);
  if (Array.isArray(v)) return v.every(storableJson);
  if (typeof v === "object" && v !== null) {
    return Object.entries(v).every(([k, x]) => storable(k) && storableJson(x));
  }
  return true;
}
/** For log/reason strings built from client input. */
function safeText(s: string): string {
  return s.replace(/\u0000/g, "").replace(new RegExp(LONE_SURROGATE.source, "g"), "\uFFFD").slice(0, 300);
}

const str =
  (max: number, min = 0): Validator =>
  (v, col) => {
    if (typeof v !== "string") throw new InvalidMutation(`${col} must be a string`);
    if (v.length < min || v.length > max) throw new InvalidMutation(`${col} length must be ${min}..${max}`);
    if (!storable(v)) throw new InvalidMutation(`${col} contains NUL or invalid UTF-16`);
    return v;
  };
const nullable =
  (inner: Validator): Validator =>
  (v, col) =>
    v === null ? null : inner(v, col);
const bool: Validator = (v, col) => {
  if (typeof v !== "boolean") throw new InvalidMutation(`${col} must be a boolean`);
  return v;
};
const uuid: Validator = (v, col) => {
  if (!isUuid(v)) throw new InvalidMutation(`${col} must be a uuid`);
  return v.toLowerCase();
};
const int =
  (max: number): Validator =>
  (v, col) => {
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0 || v > max) {
      throw new InvalidMutation(`${col} must be an integer 0..${max}`);
    }
    return v;
  };
const INT4_MAX = 2_147_483_647;
const timestamp: Validator = (v, col) => {
  if (typeof v !== "string" && typeof v !== "number") throw new InvalidMutation(`${col} must be a timestamp`);
  const ms = typeof v === "number" ? v : Date.parse(v);
  // 2000-01-01 .. 9999-12-31
  if (!Number.isFinite(ms) || ms < 946_684_800_000 || ms > 253_402_300_799_000) {
    throw new InvalidMutation(`${col} must be a valid timestamp`);
  }
  const now = Date.now();
  return new Date(ms > now + MAX_CLOCK_SKEW_MS ? now : ms).toISOString();
};
const MAX_META_BYTES = 32 * 1024;
const metaObject: Validator = (v, col) => {
  if (!isObject(v)) throw new InvalidMutation(`${col} must be an object`);
  const json = JSON.stringify(v);
  if (json.length > MAX_META_BYTES) throw new InvalidMutation(`${col} is too large`);
  if (!storableJson(v)) throw new InvalidMutation(`${col} contains NUL or invalid UTF-16`);
  return v;
};
const itemKind: Validator = (v, col) => {
  if (typeof v !== "string" || !(ITEM_KINDS as readonly string[]).includes(v)) {
    throw new InvalidMutation(`${col} must be one of ${ITEM_KINDS.join(", ")}`);
  }
  return v;
};
const sha256: Validator = (v, col) => {
  if (typeof v !== "string" || !/^[0-9a-f]{64}$/i.test(v)) throw new InvalidMutation(`${col} must be sha256 hex`);
  return v.toLowerCase();
};

interface TableSpec {
  columns: Record<string, Validator>;
  insert: string[];
  required: string[];
  update: string[];
}

const SPECS: Record<SyncTable, TableSpec> = {
  chats: {
    columns: {
      title: str(500),
      emoji: nullable(str(64)),
      color: nullable(str(64)),
      pinned: bool,
      sort_key: str(256, 1),
      created_at: timestamp,
      deleted_at: nullable(timestamp),
    },
    insert: ["title", "emoji", "color", "pinned", "sort_key", "created_at", "deleted_at"],
    required: ["title", "sort_key"],
    update: ["title", "emoji", "color", "pinned", "sort_key", "deleted_at"],
  },
  items: {
    columns: {
      chat_id: uuid,
      kind: itemKind,
      text: nullable(str(100_000)),
      meta: nullable(metaObject),
      blob_id: nullable(uuid),
      reply_to_id: nullable(uuid),
      starred: bool,
      device_id: nullable(str(200)),
      created_at: timestamp,
      deleted_at: nullable(timestamp),
    },
    insert: [
      "chat_id",
      "kind",
      "text",
      "meta",
      "blob_id",
      "reply_to_id",
      "starred",
      "device_id",
      "created_at",
      "deleted_at",
    ],
    required: ["chat_id", "kind"],
    // meta is client-settable only on insert; link previews are written by the server.
    update: ["text", "starred", "chat_id", "deleted_at"],
  },
  blobs: {
    columns: {
      sha256,
      mime: str(255, 1),
      size: int(Number.MAX_SAFE_INTEGER),
      width: nullable(int(INT4_MAX)),
      height: nullable(int(INT4_MAX)),
      duration_ms: nullable(int(INT4_MAX)),
      created_at: timestamp,
    },
    insert: ["sha256", "mime", "size", "width", "height", "duration_ms", "created_at"],
    required: ["sha256", "mime", "size"],
    update: ["width", "height", "duration_ms"],
  },
};

/** Picks and validates the allowed columns of `data`. Unknown and server-owned keys are ignored. */
function pick(spec: TableSpec, allowed: string[], data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const col of allowed) {
    if (!Object.hasOwn(data, col) || data[col] === undefined) continue;
    out[col] = spec.columns[col]!(data[col], col);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Normalize (pure) and apply (one SQL call: sync_apply_push in migrations/0003_sync_push.sql)
// ---------------------------------------------------------------------------

/** What the sync_apply_push SQL function receives per mutation. */
export type NormalizedOp =
  | { id: number; table: SyncTable; op: "insert" | "update"; row_id: string; values: Record<string, unknown> }
  | { id: number; invalid: string };

/** Validates one mutation and keeps only allowlisted columns. Never throws. */
export function normalizeMutation(userId: string, raw: RawMutation): NormalizedOp {
  try {
    return { id: raw.id, ...normalize(userId, raw) };
  } catch (err) {
    return { id: raw.id, invalid: safeText(err instanceof Error ? err.message : String(err)) };
  }
}

function normalize(userId: string, raw: RawMutation) {
  const { table, op, row_id, data } = raw as Partial<Mutation> & RawMutation;
  if (typeof table !== "string" || !(SYNC_TABLES as readonly string[]).includes(table)) {
    throw new InvalidMutation(`unknown table ${String(table)}`);
  }
  if (op !== "insert" && op !== "update") throw new InvalidMutation(`unknown op ${String(op)}`);
  if (!isUuid(row_id)) throw new InvalidMutation("row_id must be a uuid");
  if (!isObject(data)) throw new InvalidMutation("data must be an object");
  const id = row_id.toLowerCase();
  if (data.id !== undefined && (typeof data.id !== "string" || data.id.toLowerCase() !== id)) {
    throw new InvalidMutation("data.id does not match row_id");
  }
  const spec = SPECS[table as SyncTable];
  const values = pick(spec, op === "insert" ? spec.insert : spec.update, data);
  for (const col of spec.required) {
    if (op === "insert" ? values[col] == null : col in values && values[col] === null) {
      throw new InvalidMutation(`${col} is required`);
    }
  }
  if (op === "insert" && table === "blobs") {
    const hash = values.sha256 as string;
    if (id !== blobIdFor(userId, hash)) throw new InvalidMutation("blob id must be blobIdFor(user_id, sha256)");
    values.r2_key = blobR2Key(userId, hash); // server-owned; status is always 'pending'
  }
  return { table: table as SyncTable, op, row_id: id, values };
}

/** Anything with a pg-style query(): a PoolClient inside withTransaction, or httpQueryable(). */
export interface Queryable {
  query(text: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

interface SqlPushResult {
  error?: "client_user_mismatch" | "mutation_gap";
  last_mutation_id: number;
  version: number;
  changed: boolean;
  applied: number;
  link_item_ids: string[];
  invalid: { id: number; reason: string }[];
  expected?: number;
  got?: number;
}

/**
 * Applies a push in one statement. Run it in autocommit (the statement is the transaction) or
 * inside withTransaction; poke and unfurl only after the commit.
 */
export async function applyPush(db: Queryable, userId: string, req: ParsedPush): Promise<PushResult> {
  const ops = req.mutations.map((m) => normalizeMutation(userId, m));
  const { rows } = await db.query("select sync_apply_push($1, $2, $3::jsonb) as r", [
    userId,
    req.client_id,
    JSON.stringify(ops),
  ]);
  const raw = rows[0]!.r;
  const r = (typeof raw === "string" ? JSON.parse(raw) : raw) as SqlPushResult;
  if (r.error === "client_user_mismatch") {
    throw new SyncError(403, "client_user_mismatch", "client_id belongs to another user");
  }
  if (r.error === "mutation_gap") {
    throw new SyncError(409, "mutation_gap", `expected mutation ${r.expected}, got ${r.got}`, {
      last_mutation_id: Number(r.last_mutation_id),
    });
  }
  const byId = new Map(req.mutations.map((m) => [m.id, m]));
  for (const { id, reason } of r.invalid) {
    const m = byId.get(Number(id));
    console.warn(
      JSON.stringify({
        msg: "sync push: skipped invalid mutation",
        user_id: userId,
        client_id: req.client_id,
        mutation_id: Number(id),
        table: m?.table,
        op: m?.op,
        row_id: m?.row_id,
        reason,
      }),
    );
  }
  return {
    last_mutation_id: Number(r.last_mutation_id),
    version: Number(r.version),
    changed: r.changed,
    insertedLinkItemIds: r.link_item_ids,
    applied: r.applied,
    invalid: r.invalid.length,
  };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
