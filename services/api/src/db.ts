import { neon, Pool, type PoolClient } from "@neondatabase/serverless";

// Postgres access through @neondatabase/serverless over WebSockets, which supports interactive
// transactions (push needs `select … for update`; pull needs one REPEATABLE READ snapshot).
// Workers can't share a socket across requests, so each request makes its own Pool and ends it.

export type Tx = PoolClient;

export interface TxOptions {
  isolation?: "read committed" | "repeatable read" | "serializable";
  readOnly?: boolean;
}

export async function withTransaction<T>(
  env: Pick<Env, "DATABASE_URL">,
  fn: (tx: Tx) => Promise<T>,
  opts: TxOptions = {},
): Promise<T> {
  const pool = new Pool({ connectionString: env.DATABASE_URL });
  const client = await pool.connect();
  try {
    const mode = [
      opts.isolation ? `isolation level ${opts.isolation}` : "",
      opts.readOnly ? "read only" : "",
    ]
      .filter(Boolean)
      .join(" ");
    await client.query(`begin ${mode}`.trim());
    try {
      const result = await fn(client);
      await client.query("commit");
      return result;
    } catch (err) {
      await client.query("rollback").catch(() => {});
      throw err;
    }
  } finally {
    client.release();
    await pool.end();
  }
}

/** One-off query outside a transaction. */
export async function query<R extends Record<string, unknown> = Record<string, unknown>>(
  env: Pick<Env, "DATABASE_URL">,
  sql: string,
  params: unknown[] = [],
): Promise<R[]> {
  const pool = new Pool({ connectionString: env.DATABASE_URL });
  try {
    const res = await pool.query(sql, params);
    return res.rows as R[];
  } finally {
    await pool.end();
  }
}

// ---------------------------------------------------------------------------
// HTTP (one fetch per call). Sync uses these: Neon is tens of ms from the edge, and a WebSocket
// Pool costs a handshake plus begin/commit round trips on every request.
// ---------------------------------------------------------------------------

export type Row = Record<string, unknown>;

/** pg-style `query()` over Neon's HTTP endpoint. Each call is one autocommit statement. */
export function httpQueryable(env: Pick<Env, "DATABASE_URL">): {
  query(text: string, params?: unknown[]): Promise<{ rows: Row[] }>;
} {
  const sql = neon(env.DATABASE_URL);
  return {
    query: async (text, params = []) => ({ rows: (await sql.query(text, params)) as Row[] }),
  };
}

export interface SnapshotQuery {
  text: string;
  params?: unknown[];
}

/**
 * Runs several queries in ONE non-interactive transaction over HTTP (a single fetch) and returns
 * each query's rows. Default: REPEATABLE READ READ ONLY, so all results come from one snapshot.
 */
export async function snapshotQueries(
  env: Pick<Env, "DATABASE_URL">,
  queries: SnapshotQuery[],
  opts: { isolation?: "RepeatableRead" | "Serializable" | "ReadCommitted"; readOnly?: boolean } = {},
): Promise<Row[][]> {
  const sql = neon(env.DATABASE_URL);
  const results = await sql.transaction(
    queries.map((q) => sql.query(q.text, q.params ?? [])),
    { isolationLevel: opts.isolation ?? "RepeatableRead", readOnly: opts.readOnly ?? true },
  );
  return results as Row[][];
}
