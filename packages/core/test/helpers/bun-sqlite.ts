// LocalDb adapter over bun:sqlite for tests. Same contract the platform adapters implement:
// async methods, transactions via BEGIN IMMEDIATE / COMMIT / ROLLBACK, serialized.
import { Database } from "bun:sqlite";
import type { LocalDb, LocalDbExecutor, RunResult, SqlValue } from "../../src/client/types";

export interface TestDb extends LocalDb {
  raw: Database;
}

export function bunDb(opts: { noFts?: boolean; path?: string } = {}): TestDb {
  const raw = new Database(opts.path ?? ":memory:");
  const check = (sql: string) => {
    // Simulates an SQLite build without FTS5 (e.g. some web builds).
    if (opts.noFts && /fts5/i.test(sql)) throw new Error("no such module: fts5");
  };
  const exec: LocalDbExecutor = {
    async exec(sql) {
      check(sql);
      raw.run(sql);
    },
    async run(sql, params: SqlValue[] = []): Promise<RunResult> {
      check(sql);
      const r = raw.query(sql).run(...(params as never[]));
      return { changes: r.changes, lastInsertRowId: Number(r.lastInsertRowid) };
    },
    async all<T>(sql: string, params: SqlValue[] = []) {
      check(sql);
      return raw.query(sql).all(...(params as never[])) as T[];
    },
    async get<T>(sql: string, params: SqlValue[] = []) {
      check(sql);
      return (raw.query(sql).get(...(params as never[])) as T | null) ?? null;
    },
  };
  let tail: Promise<unknown> = Promise.resolve();
  return {
    raw,
    ...exec,
    transaction<T>(fn: (tx: LocalDbExecutor) => Promise<T>): Promise<T> {
      const next = tail.then(async () => {
        raw.run("BEGIN IMMEDIATE");
        try {
          const result = await fn(exec);
          raw.run("COMMIT");
          return result;
        } catch (e) {
          raw.run("ROLLBACK");
          throw e;
        }
      });
      tail = next.catch(() => undefined);
      return next;
    },
    async close() {
      raw.close();
    },
  };
}
