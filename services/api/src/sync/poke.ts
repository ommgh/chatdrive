// Every server write goes through the bump_sync_version trigger and must be followed by a poke,
// so the user's connected devices pull. Call it after the transaction commits.
export async function poke(env: Pick<Env, "USER_SYNC">, userId: string, version: number): Promise<void> {
  const stub = env.USER_SYNC.get(env.USER_SYNC.idFromName(userId));
  await stub.poke(version);
}

/** Current per-user version, for poking after a write whose new version you didn't read back. */
export const CURRENT_VERSION_SQL = "select version from sync_users where user_id = $1";
