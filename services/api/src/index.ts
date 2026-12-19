import { Hono } from "hono";

export { UserSync } from "./sync/user-sync";

// Chat Drive API. Devices read and write their local SQLite and sync through these routes.
// The protocol is specified in docs/ARCHITECTURE.md, "Sync protocol".
const app = new Hono<{ Bindings: Env }>();

app.get("/health", (c) => c.json({ ok: true }));

// Sync: push. Body: PushRequest (@chatdrive/core). In one transaction: lock sync_clients for
// client_id, skip mutations already applied, apply the rest (column allowlist, ownership check;
// the bump_sync_version trigger stamps versions), store last_mutation_id. Then poke the user's
// UserSync object. Returns PushResponse.
app.post("/v1/sync/push", (c) => c.json({ error: "not implemented" }, 501));

// Sync: pull. Body: PullRequest. Returns this user's chats, items and blobs with
// version > cursor, ordered by version and capped at limit, as a PullResponse.
app.post("/v1/sync/pull", (c) => c.json({ error: "not implemented" }, 501));

// Sync: live pokes. Authenticate, then forward the WebSocket upgrade to the user's object:
//   c.env.USER_SYNC.get(c.env.USER_SYNC.idFromName(userId)).fetch(c.req.raw)
app.get("/v1/sync/ws", (c) => c.json({ error: "not implemented" }, 501));

// Returns a presigned R2 PUT URL (multipart for large videos) so the client uploads bytes
// straight to R2. Dedupes by (user_id, sha256).
app.post("/v1/blobs/presign", (c) => c.json({ error: "not implemented" }, 501));

// Marks a blob as uploaded and queues thumbnail and preview generation.
app.post("/v1/blobs/:id/complete", (c) => c.json({ error: "not implemented" }, 501));

// Fetches OpenGraph data for a link item and copies the preview image into R2.
app.post("/v1/links/unfurl", (c) => c.json({ error: "not implemented" }, 501));

export default app;
