import { Hono } from "hono";

// Chat Drive API. Clients read from their local SQLite (synced by PowerSync);
// this Worker handles writes and the jobs that need a server. See docs/ARCHITECTURE.md.
const app = new Hono<{ Bindings: Env }>();

app.get("/health", (c) => c.json({ ok: true }));

// PowerSync upload: applies a batch of the client's local writes (CRUD ops) to Postgres,
// after checking that every row belongs to the signed-in user.
app.post("/v1/sync/upload", (c) => c.json({ error: "not implemented" }, 501));

// Returns a presigned R2 PUT URL (multipart for large videos) so the client uploads bytes
// straight to R2. Dedupes by (user_id, sha256).
app.post("/v1/blobs/presign", (c) => c.json({ error: "not implemented" }, 501));

// Marks a blob as uploaded and queues thumbnail and preview generation.
app.post("/v1/blobs/:id/complete", (c) => c.json({ error: "not implemented" }, 501));

// Fetches OpenGraph data for a link item and copies the preview image into R2.
app.post("/v1/links/unfurl", (c) => c.json({ error: "not implemented" }, 501));

export default app;
