// LocalDb (packages/core/src/client/types.ts) over expo-sqlite. One database file per user:
// chatdrive-<userId>.db.
//
// iOS/Android: transactions use withExclusiveTransactionAsync (a separate connection; every
// statement goes through `tx`). Writes outside a transaction wait for running transactions
// (a JS mutex), so they never hit "database is locked". Reads go straight to the main
// connection (WAL lets them run beside a write).
//
// Desktop (Tauri): SQLite in the Rust shell through IPC (apps/desktop/src-tauri/src/db.rs), with
// FTS5. expo-sqlite can't run there: WebKitGTK doesn't implement createSyncAccessHandle, which its
// OPFS storage needs. Statements are serialized by the same mutex as on web.
//
// Web (browsers): expo-sqlite's wasm worker on OPFS. It has no
// withExclusiveTransactionAsync, so a transaction is BEGIN IMMEDIATE / COMMIT on the single
// connection, with every other statement queued behind it by the same mutex. Needs
// SharedArrayBuffer, i.e. COOP/COEP headers (metro.config.js for dev; the host or Tauri for
// builds). The bundled web wasm has no FTS5: the engine falls back to LIKE search there.

import type { LocalDb, LocalDbExecutor, RunResult, SqlValue } from "@chatdrive/core";
import * as SQLite from "expo-sqlite";
import { Platform } from "react-native";

import { desktopInvoke, type Invoke } from "@/lib/desktop";

type Exec = Pick<SQLite.SQLiteDatabase, "execAsync" | "runAsync" | "getAllAsync" | "getFirstAsync">;

class Mutex {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(fn, fn);
    this.tail = next.catch(() => {});
    return next;
  }
}

function executor(conn: Exec): LocalDbExecutor {
  return {
    exec: (sql) => conn.execAsync(sql),
    run: async (sql, params: SqlValue[] = []): Promise<RunResult> => {
      const r = await conn.runAsync(sql, params);
      return { changes: r.changes, lastInsertRowId: r.lastInsertRowId };
    },
    all: <T,>(sql: string, params: SqlValue[] = []) => conn.getAllAsync<T>(sql, params),
    get: async <T,>(sql: string, params: SqlValue[] = []) => (await conn.getFirstAsync<T>(sql, params)) ?? null,
  };
}

export function databaseName(userId: string): string {
  return `chatdrive-${userId.replace(/[^a-zA-Z0-9-]/g, "")}.db`;
}

export async function openLocalDb(userId: string): Promise<LocalDb> {
  const invoke = Platform.OS === "web" ? desktopInvoke() : null;
  if (invoke) return openDesktopDb(databaseName(userId), invoke);
  const db = await SQLite.openDatabaseAsync(databaseName(userId));
  const web = Platform.OS === "web";
  const lock = new Mutex();
  const direct = executor(db);

  if (!web) {
    await db.execAsync("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  }

  // Web: everything is serialized on the one connection. Native: only writes are.
  const read = <T,>(fn: () => Promise<T>) => (web ? lock.run(fn) : fn());

  return {
    exec: (sql) => lock.run(() => direct.exec(sql)),
    run: (sql, params) => lock.run(() => direct.run(sql, params)),
    all: <T,>(sql: string, params?: SqlValue[]) => read(() => direct.all<T>(sql, params)),
    get: <T,>(sql: string, params?: SqlValue[]) => read(() => direct.get<T>(sql, params)),
    transaction: <T,>(fn: (tx: LocalDbExecutor) => Promise<T>) =>
      lock.run(async () => {
        if (web) {
          await db.execAsync("BEGIN IMMEDIATE");
          try {
            const result = await fn(direct);
            await db.execAsync("COMMIT");
            return result;
          } catch (e) {
            await db.execAsync("ROLLBACK").catch(() => {});
            throw e;
          }
        }
        let result!: T;
        await db.withExclusiveTransactionAsync(async (txn) => {
          result = await fn(executor(txn));
        });
        return result;
      }),
    close: () => lock.run(() => db.closeAsync()),
  };
}

async function openDesktopDb(name: string, invoke: Invoke): Promise<LocalDb> {
  await invoke("db_open", { name });
  const lock = new Mutex();
  const enc = (params: SqlValue[] = []) => params.map((v) => (v instanceof Uint8Array ? Array.from(v) : v));
  const direct: LocalDbExecutor = {
    exec: (sql) => invoke<void>("db_exec", { name, sql }),
    run: (sql, params) => invoke<RunResult>("db_run", { name, sql, params: enc(params) }),
    all: <T,>(sql: string, params?: SqlValue[]) => invoke<T[]>("db_all", { name, sql, params: enc(params) }),
    get: async <T,>(sql: string, params?: SqlValue[]) => (await invoke<T[]>("db_all", { name, sql, params: enc(params) }))[0] ?? null,
  };
  return {
    exec: (sql) => lock.run(() => direct.exec(sql)),
    run: (sql, params) => lock.run(() => direct.run(sql, params)),
    all: <T,>(sql: string, params?: SqlValue[]) => lock.run(() => direct.all<T>(sql, params)),
    get: <T,>(sql: string, params?: SqlValue[]) => lock.run(() => direct.get<T>(sql, params)),
    transaction: <T,>(fn: (tx: LocalDbExecutor) => Promise<T>) =>
      lock.run(async () => {
        await direct.exec("BEGIN IMMEDIATE");
        try {
          const result = await fn(direct);
          await direct.exec("COMMIT");
          return result;
        } catch (e) {
          await direct.exec("ROLLBACK").catch(() => {});
          throw e;
        }
      }),
    close: () => lock.run(() => invoke<void>("db_close", { name })),
  };
}

/** true if this SQLite build has FTS5 (native builds do; the bundled web wasm doesn't). */
export async function hasFts5(db: LocalDbExecutor): Promise<boolean> {
  try {
    const row = await db.get<{ ok: number }>("SELECT sqlite_compileoption_used('ENABLE_FTS5') AS ok");
    return Number(row?.ok) === 1;
  } catch {
    return false;
  }
}
