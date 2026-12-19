import { Hono } from "hono";
import { cors } from "hono/cors";
import { requireAuth } from "./auth";
import { blobRoutes } from "./routes/blobs";
import { syncRoutes } from "./routes/sync";
import { SyncError } from "./sync/errors";
import type { AppEnv } from "./types";

export { UserSync } from "./sync/user-sync";

// Chat Drive API. Devices read and write their local SQLite and sync through these routes.
// The protocol is specified in docs/ARCHITECTURE.md, "Sync protocol".
const app = new Hono<AppEnv>();

// Web and the Tauri desktop call the API cross-origin. Auth is a bearer token, not cookies.
app.use("*", cors({ origin: (origin) => origin ?? "*", allowHeaders: ["Authorization", "Content-Type"], maxAge: 86400 }));

app.get("/health", (c) => c.json({ ok: true }));

app.use("/v1/*", requireAuth);
app.route("/v1/sync", syncRoutes);
app.route("/v1/blobs", blobRoutes);

app.onError((err, c) => {
  if (err instanceof SyncError) return c.json(err.body(), err.status);
  console.error(err);
  return c.json({ error: "internal error", code: "internal" }, 500);
});

export default app;
