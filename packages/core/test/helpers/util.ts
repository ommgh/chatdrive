import { createClient, type EngineTuning } from "../../src/client";
import type { ChatDriveClient, LocalDb } from "../../src/client/types";
import { bunDb } from "./bun-sqlite";
import type { FakeServer } from "./fake-server";

export const FAST: EngineTuning = {
  pushDebounceMs: 5,
  backoffBaseMs: 10,
  backoffMaxMs: 40,
  pingIntervalMs: 20,
  pullLimit: 1000,
};

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function waitFor(cond: () => boolean | Promise<boolean>, what = "condition", timeout = 3000): Promise<void> {
  const start = Date.now();
  while (!(await cond())) {
    if (Date.now() - start > timeout) throw new Error(`timed out waiting for ${what}`);
    await sleep(3);
  }
}

export interface MakeClientOptions {
  userId?: string;
  db?: LocalDb;
  tuning?: EngineTuning;
  deviceName?: string;
  getToken?: () => Promise<string | null>;
  errors?: unknown[];
}

export function makeClient(server: FakeServer, o: MakeClientOptions = {}): ChatDriveClient {
  const userId = o.userId ?? "user-1";
  return createClient(
    {
      db: o.db ?? bunDb(),
      userId,
      deviceName: o.deviceName ?? "test",
      onError: (e) => o.errors?.push(e),
      api: {
        baseUrl: "http://api.test/",
        getToken: o.getToken ?? (async () => server.tokenFor(userId)),
        fetch: server.fetch,
        WebSocket: server.WebSocket,
      },
    },
    { ...FAST, ...o.tuning },
  );
}
