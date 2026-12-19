import { mock } from "bun:test";
import { signTestToken } from "./jwt";
import { testDatabaseUrl } from "./env";

// Loads the Hono app under bun. `cloudflare:workers` only exists in workerd, so it is stubbed;
// USER_SYNC is a fake namespace that records pokes instead of a real Durable Object.
mock.module("cloudflare:workers", () => ({ DurableObject: class {} }));
const { default: app } = await import("../../src/index");

export interface Poke {
  userId: string;
  version: number;
}

export function makeTestEnv(pokes: Poke[] = []): Env {
  const ns = {
    idFromName: (name: string) => ({ name }),
    get: (id: { name: string }) => ({
      poke: async (version: number) => {
        pokes.push({ userId: id.name, version });
      },
      fetch: async () => new Response("no durable objects in bun tests", { status: 501 }),
    }),
  };
  return {
    DATABASE_URL: testDatabaseUrl(),
    NEON_AUTH_JWKS_URL: "http://localhost/unused-in-tests",
    NEON_AUTH_URL: "http://localhost/unused-in-tests",
    USER_SYNC: ns,
  } as unknown as Env;
}

/** POSTs JSON as `userId` (a locally signed token) and returns status + parsed body. */
export async function postAs<T = any>(
  env: Env,
  userId: string,
  path: string,
  body: unknown,
): Promise<{ status: number; body: T }> {
  const token = await signTestToken(userId);
  const res = await app.request(
    path,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    env,
  );
  return { status: res.status, body: (await res.json()) as T };
}

export { app };
