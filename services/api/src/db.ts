import { neon, Pool, type PoolClient } from "@neondatabase/serverless";

// Postgres access through @neondatabase/serverless over WebSockets, which supports interactive
// transactions (push needs `select … for update`; pull needs one REPEATABLE READ snapshot).
// Workers can't share a socket across requests, so each request makes its own Pool and ends it.

export type Tx = PoolClient;

/**
 * A request-scoped Pool. Without an "error" listener, an idle connection dropped by Neon (or the
 * socket closing after the request) is emitted as an unhandled error and crashes wrangler dev.
 */
function newPool(env: Pick<Env, "DATABASE_URL">): Pool {
  const pool = new Pool({ connectionString: env.DATABASE_URL });
  pool.on("error", (err: Error) => console.warn("postgres pool error (idle connection):", err.message));
  return pool;
}

async function endPool(pool: Pool): Promise<void> {
  await pool.end().catch((err: unknown) => console.warn("postgres pool end failed:", err));
}

export interface TxOptions {
  isolation?: "read committed" | "repeatable read" | "serializable";
  readOnly?: boolean;
}

export async function withTransaction<T>(
  env: Pick<Env, "DATABASE_URL">,
  fn: (tx: Tx) => Promise<T>,
  opts: TxOptions = {},
): Promise<T> {
  const pool = newPool(env);
  let client: PoolClient | undefined;
  let broken: Error | undefined;
  try {
    client = await pool.connect();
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
      await client.query("rollback").catch((e: unknown) => {
        broken = e instanceof Error ? e : new Error(String(e));
      });
      throw err;
    }
  } finally {
    // A connection whose rollback failed is destroyed rather than returned to the pool.
    client?.release(broken);
    await endPool(pool);
  }
}

/** One-off query outside a transaction. */
export async function query<R extends Record<string, unknown> = Record<string, unknown>>(
  env: Pick<Env, "DATABASE_URL">,
  sql: string,
  params: unknown[] = [],
): Promise<R[]> {
  const pool = newPool(env);
  try {
    const res = await pool.query(sql, params);
    return res.rows as R[];
  } finally {
    await endPool(pool);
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
