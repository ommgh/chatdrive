import type { PushResponse } from "@chatdrive/core";
import { Hono, type Context } from "hono";
import { WS_PROTOCOL } from "../auth";
import { httpQueryable, snapshotQueries } from "../db";
import { unfurlItems } from "../links/unfurl";
import { SyncError } from "../sync/errors";
import { poke } from "../sync/poke";
import { applyPull, parsePullRequest } from "../sync/pull";
import { applyPush, parsePushRequest } from "../sync/push";
import type { AppEnv } from "../types";

// POST /push, POST /pull, GET /ws. Protocol: docs/ARCHITECTURE.md, "Sync protocol".
// requireAuth (mounted on /v1/* in index.ts) has already set userId.
export const syncRoutes = new Hono<AppEnv>();

syncRoutes.onError((err, c) => {
  if (err instanceof SyncError) return c.json(err.body(), err.status);
  throw err;
});

async function jsonBody(c: Context<AppEnv>): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    throw new SyncError(400, "bad_request", "body must be JSON");
  }
}

/** Runs work after the response (ctx.waitUntil in Workers; plain fire-and-forget elsewhere, e.g. tests). */
function background(c: Context<AppEnv>, work: Promise<unknown>, what: string): void {
  const safe = work.catch((err) => console.error(`${what} failed`, err));
  try {
    c.executionCtx.waitUntil(safe);
  } catch {
    // No ExecutionContext (unit tests): the promise still runs.
  }
}

syncRoutes.post("/push", async (c) => {
  const userId = c.get("userId");
  const req = parsePushRequest(await jsonBody(c));
  // One statement (sync_apply_push) in autocommit: it is its own transaction, committed on return.
  const result = await applyPush(httpQueryable(c.env), userId, req);
  if (result.changed) background(c, poke(c.env, userId, result.version), "poke");
  if (result.insertedLinkItemIds.length) {
    background(c, unfurlItems(c.env, userId, result.insertedLinkItemIds), "unfurl");
  }
  return c.json({ last_mutation_id: result.last_mutation_id } satisfies PushResponse);
});

syncRoutes.post("/pull", async (c) => {
  const userId = c.get("userId");
  const req = parsePullRequest(await jsonBody(c));
  const res = await applyPull((queries) => snapshotQueries(c.env, queries), userId, req);
  return c.json(res);
});

syncRoutes.get("/ws", async (c) => {
  if (c.req.header("Upgrade")?.toLowerCase() !== "websocket") {
    return c.json({ error: "expected a websocket upgrade", code: "upgrade_required" }, 426);
  }
  const userId = c.get("userId");
  const stub = c.env.USER_SYNC.get(c.env.USER_SYNC.idFromName(userId));
  const res = await stub.fetch(c.req.raw);
  if (res.status !== 101 || !res.webSocket) return res;
  // Rebuild the response: a stub's response has immutable headers, and later middleware (cors)
  // sets headers on it. Browsers drop the socket unless the chosen subprotocol is echoed.
  const headers = new Headers(res.headers);
  const offered = (c.req.header("Sec-WebSocket-Protocol") ?? "").split(",").map((p) => p.trim());
  if (offered.includes(WS_PROTOCOL)) headers.set("Sec-WebSocket-Protocol", WS_PROTOCOL);
  return new Response(null, { status: 101, webSocket: res.webSocket, headers });
});
