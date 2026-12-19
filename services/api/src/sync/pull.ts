import type { Blob, Chat, Item, PullRequest, PullResponse } from "@chatdrive/core";
import { SyncError } from "./errors";
import { BLOB_COLUMNS, CHAT_COLUMNS, ITEM_COLUMNS, toBlob, toChat, toItem } from "./rows";

// POST /v1/sync/pull, per docs/ARCHITECTURE.md "Sync protocol". All reads run in one
// REPEATABLE READ READ ONLY transaction (one HTTP round trip via snapshotQueries), so the rows,
// sync_users.version and last_mutation_id come from the same snapshot.

export const DEFAULT_PULL_LIMIT = 500;
export const MAX_PULL_LIMIT = 1000;

export interface ParsedPull {
  client_id: string;
  cursor: number;
  limit: number;
}

export function parsePullRequest(body: unknown): ParsedPull {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new SyncError(400, "bad_request", "body must be a JSON object");
  }
  const { client_id, cursor, limit } = body as Partial<PullRequest>;
  if (typeof client_id !== "string" || !client_id || client_id.length > 200 || client_id.includes("\u0000")) {
    throw new SyncError(400, "bad_request", "client_id must be a non-empty string");
  }
  if (typeof cursor !== "number" || !Number.isSafeInteger(cursor) || cursor < 0) {
    throw new SyncError(400, "bad_request", "cursor must be a non-negative integer");
  }
  let lim = DEFAULT_PULL_LIMIT;
  if (limit !== undefined && limit !== null) {
    if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1) {
      throw new SyncError(400, "bad_request", "limit must be a positive integer");
    }
    lim = Math.min(limit, MAX_PULL_LIMIT);
  }
  return { client_id, cursor, limit: lim };
}

type Tagged =
  | { t: "chats"; row: Chat }
  | { t: "items"; row: Item }
  | { t: "blobs"; row: Blob };

type Row = Record<string, unknown>;

/** Runs the queries in one REPEATABLE READ READ ONLY transaction and returns each one's rows. */
export type SnapshotRunner = (queries: { text: string; params: unknown[] }[]) => Promise<Row[][]>;

export async function applyPull(run: SnapshotRunner, userId: string, req: ParsedPull): Promise<PullResponse> {
  // limit + 1 per table: if the merged set exceeds limit, rows were cut (more = true); otherwise
  // every table returned all its remaining rows.
  const params = [userId, req.cursor, req.limit + 1];
  const where = "where user_id = $1 and version > $2 order by version limit $3";
  const [su, chats, items, blobs, client] = await run([
    { text: "select version from sync_users where user_id = $1", params: [userId] },
    { text: `select ${CHAT_COLUMNS} from chats ${where}`, params },
    { text: `select ${ITEM_COLUMNS} from items ${where}`, params },
    { text: `select ${BLOB_COLUMNS} from blobs ${where}`, params },
    {
      text: "select last_mutation_id from sync_clients where client_id = $1 and user_id = $2",
      params: [req.client_id, userId],
    },
  ]);

  const serverVersion = su![0] ? Number(su![0].version) : 0;
  if (req.cursor > serverVersion) {
    throw new SyncError(409, "cursor_ahead", "cursor is ahead of the server; reset it to 0 and pull again", {
      version: serverVersion,
    });
  }

  const merged: Tagged[] = [
    ...chats!.map((r) => ({ t: "chats" as const, row: toChat(r) })),
    ...items!.map((r) => ({ t: "items" as const, row: toItem(r) })),
    ...blobs!.map((r) => ({ t: "blobs" as const, row: toBlob(r) })),
  ].sort((a, b) => a.row.version - b.row.version);

  const more = merged.length > req.limit;
  const page = more ? merged.slice(0, req.limit) : merged;

  const res: PullResponse = {
    cursor: page.length ? page[page.length - 1]!.row.version : req.cursor,
    last_mutation_id: client![0] ? Number(client![0].last_mutation_id) : 0,
    chats: [],
    items: [],
    blobs: [],
    more,
  };
  for (const e of page) {
    if (e.t === "chats") res.chats.push(e.row);
    else if (e.t === "items") res.items.push(e.row);
    else res.blobs.push(e.row);
  }
  return res;
}
