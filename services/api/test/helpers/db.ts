import { Pool } from "@neondatabase/serverless";
import { testDatabaseUrl } from "./env";

/** Env subset for withTransaction / query against the Neon test branch. */
export function testDbEnv(): { DATABASE_URL: string } {
  return { DATABASE_URL: testDatabaseUrl() };
}

/** A random user id so concurrent test runs never collide. */
export function testUserId(): string {
  return `test_${crypto.randomUUID()}`;
}

export async function sql<R extends Record<string, unknown> = Record<string, unknown>>(
  text: string,
  params: unknown[] = [],
): Promise<R[]> {
  const pool = new Pool({ connectionString: testDatabaseUrl() });
  try {
    return (await pool.query(text, params)).rows as R[];
  } finally {
    await pool.end();
  }
}

/** Deletes every row a test user created (children first because of the foreign keys). */
export async function cleanupUsers(userIds: string[], databaseUrl = testDatabaseUrl()): Promise<void> {
  if (!userIds.length) return;
  const pool = new Pool({ connectionString: databaseUrl });
  try {
    const client = await pool.connect();
    try {
      await client.query("begin");
      // items can reference each other (reply_to_id): clear those links first.
      await client.query("update items set reply_to_id = null where user_id = any($1) and reply_to_id is not null", [userIds]);
      for (const t of ["items", "blobs", "chats", "sync_clients", "sync_users"]) {
        await client.query(`delete from ${t} where user_id = any($1)`, [userIds]);
      }
      await client.query("commit");
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}
