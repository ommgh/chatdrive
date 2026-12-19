// Local search: FTS5 when the SQLite build has it, LIKE otherwise. Both match every query word
// (AND, prefix match) in item text, link title/description/url/site name and file name, skip
// soft-deleted items and items in deleted chats, and return snippets with [[ ]] around matches.

import type { ItemKind } from "../index";
import { rowToItem } from "./rows";
import type { LocalDbExecutor, SearchResult, SqlValue } from "./types";

export interface SearchOptions {
  kinds?: ItemKind[];
  chatId?: string;
  limit: number;
}

/** Split a user query into words, dropping pure punctuation (which FTS5 can't match). */
export function queryWords(query: string): string[] {
  return query
    .split(/\s+/)
    .map((w) => w.replace(/^["'`]+|["'`]+$/g, ""))
    .filter((w) => /[0-9A-Za-zÀ-￿]/.test(w));
}

/** FTS5 MATCH expression: every word as a quoted prefix phrase, ANDed. */
export function ftsQuery(words: string[]): string {
  return words.map((w) => `"${w.replace(/"/g, '""')}"*`).join(" ");
}

function filters(opts: SearchOptions, params: SqlValue[]): string {
  let sql = " AND i.deleted_at IS NULL AND c.deleted_at IS NULL";
  if (opts.kinds && opts.kinds.length) {
    sql += ` AND i.kind IN (${opts.kinds.map(() => "?").join(", ")})`;
    params.push(...opts.kinds);
  }
  if (opts.chatId) {
    sql += " AND i.chat_id = ?";
    params.push(opts.chatId);
  }
  return sql;
}

type Row = Record<string, unknown>;

function toResult(r: Row, snippet: string): SearchResult {
  return {
    item: rowToItem(r),
    chat: {
      id: String(r.chat_id),
      title: r.c_title == null ? "" : String(r.c_title),
      emoji: r.c_emoji == null ? null : String(r.c_emoji),
      color: r.c_color == null ? null : String(r.c_color),
    },
    snippet,
  };
}

const SELECT = `SELECT i.*, c.title AS c_title, c.emoji AS c_emoji, c.color AS c_color`;

export async function searchFts(db: LocalDbExecutor, words: string[], opts: SearchOptions): Promise<SearchResult[]> {
  const params: SqlValue[] = [ftsQuery(words)];
  const where = filters(opts, params);
  params.push(opts.limit);
  const rows = await db.all<Row>(
    `${SELECT}, snippet(items_fts, -1, '[[', ']]', '…', 12) AS snip
     FROM items_fts
     JOIN items i ON i.seq = items_fts.rowid
     LEFT JOIN chats c ON c.id = i.chat_id
     WHERE items_fts MATCH ?${where}
     ORDER BY bm25(items_fts), i.created_at DESC
     LIMIT ?`,
    params,
  );
  return rows.map((r) => toResult(r, String(r.snip ?? "")));
}

const META_FIELDS = ["title", "description", "url", "site_name", "filename"] as const;

const HAYSTACK =
  "(coalesce(i.text, '')" +
  META_FIELDS.map((f) => ` || ' ' || coalesce(json_extract(i.meta, '$.${f}'), '')`).join("") +
  ")";

function likePattern(word: string): string {
  return `%${word.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
}

export async function searchLike(db: LocalDbExecutor, words: string[], opts: SearchOptions): Promise<SearchResult[]> {
  const params: SqlValue[] = [];
  const conds = words.map((w) => {
    params.push(likePattern(w));
    return `${HAYSTACK} LIKE ? ESCAPE '\\'`;
  });
  const where = filters(opts, params);
  params.push(opts.limit);
  const rows = await db.all<Row>(
    `${SELECT} FROM items i LEFT JOIN chats c ON c.id = i.chat_id
     WHERE ${conds.join(" AND ")}${where}
     ORDER BY i.created_at DESC, i.id DESC
     LIMIT ?`,
    params,
  );
  return rows.map((r) => {
    const item = rowToItem(r);
    const fields = [item.text, ...META_FIELDS.map((f) => item.meta?.[f])].filter(
      (v): v is string => typeof v === "string" && v.length > 0,
    );
    return toResult(r, makeSnippet(fields, words));
  });
}

/** Snippet like FTS5's: the field with the first match, a window around it, matches in [[ ]]. */
export function makeSnippet(fields: string[], words: string[], radius = 40): string {
  const lowerWords = words.map((w) => w.toLowerCase());
  let field = fields[0] ?? "";
  let first = -1;
  for (const f of fields) {
    const lf = f.toLowerCase();
    const idx = Math.min(...lowerWords.map((w) => lf.indexOf(w)).filter((i) => i >= 0));
    if (Number.isFinite(idx)) {
      field = f;
      first = idx;
      break;
    }
  }
  if (first < 0) return field.length > radius * 2 ? field.slice(0, radius * 2) + "…" : field;
  const start = Math.max(0, first - radius);
  const end = Math.min(field.length, first + radius * 2);
  const windowText = field.slice(start, end);
  // Mark every occurrence of every word inside the window, without overlapping marks.
  const lw = windowText.toLowerCase();
  const marks: Array<[number, number]> = [];
  for (const w of lowerWords) {
    if (!w) continue;
    for (let i = lw.indexOf(w); i >= 0; i = lw.indexOf(w, i + w.length)) marks.push([i, i + w.length]);
  }
  marks.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let out = "";
  let pos = 0;
  for (const [s, e] of marks) {
    if (s < pos) continue;
    out += windowText.slice(pos, s) + "[[" + windowText.slice(s, e) + "]]";
    pos = e;
  }
  out += windowText.slice(pos);
  return (start > 0 ? "…" : "") + out + (end < field.length ? "…" : "");
}
