# Chat Drive: architecture and tech stack decisions

Decided 2026-12-19 (sync changed the same day from PowerSync to our own; see decision 7). The product itself is described in [IDEA.md](./IDEA.md).

## Decisions

| # | Decision | Choice | Why | Rejected |
|---|---|---|---|---|
| 1 | Mobile | **Expo (SDK 58) + Expo Router**, React Native 0.88 | Native feel for long chats full of media. The share-sheet extension needs native code anyway. EAS handles builds and over-the-air updates. | Tauri mobile (a web page in a wrapper; weaker for this UI), Flutter |
| 2 | Web | **The same Expo app's web build** (react-native-web), `web.output: "single"` | One UI codebase. Works like WhatsApp Web. | A separate Next.js app |
| 3 | Desktop | **Tauri 2** wrapped around the Expo web build | Windows, macOS and Linux from one shell. ~10 MB installers. Native tray, global hotkeys, file drop, clipboard, and file-system access through Rust plugins. | Electron (heavier, fine fallback), React Native Windows/macOS (no Linux) |
| 4 | Database | **Neon Postgres** | Plain Postgres, serverless, free tier, branching. Can be provisioned from Claude through the Neon MCP. | Supabase (also fine, but we only need Postgres and auth) |
| 5 | Auth | **Neon Auth** (managed Better Auth) | Sits next to the database; user ids live in Postgres. | Clerk, Supabase Auth |
| 6 | File storage | **Cloudflare R2** | S3-compatible, **no download (egress) fees**. This app's job is pulling the same files onto 3–4 devices, and on S3 that egress would be the biggest cost. About $0.015 per GB-month. | S3, Supabase Storage, Neon Object Storage |
| 7 | Sync | **Our own push/pull sync**: SQLite on every device, an outbox of mutations pushed to the Worker, pulls by per-user version, and a per-user **Durable Object** that pokes devices to pull | **No extra vendor or server**: it runs on Neon + Cloudflare, which we already use. The data suits a simple protocol: one user per dataset, mostly new rows, last-write-wins is fine. Full control over behaviour and cost. See [Sync protocol](#sync-protocol). | PowerSync Cloud (one more vendor and dashboard). PowerSync self-hosted (still needs a container running somewhere). Neon Realtime + TanStack DB (beta, unstable protocol, React Native not an official client; the most realistic alternative if ours gets painful). ElectricSQL (hosted cloud shut down; succeeded by Neon Realtime). Zero. |
| 8 | API | **Hono on Cloudflare Workers** (+ Queues later) | Next to R2, cheap, quick to deploy. Handles writes, presigned upload URLs, link previews, and thumbnail jobs. | A Node server on Railway (still an option for ffmpeg video jobs) |
| 9 | End-to-end encryption | **Not in v1** | E2E would stop the server from searching, building link previews, making thumbnails, or AI tagging. Designed so it can be added later per blob. | — |
| 10 | Package manager and monorepo | **bun workspaces + Turborepo**, `linker = "hoisted"` | Expo/Metro need a hoisted `node_modules`; bun's default isolated linker duplicates native modules (expo-doctor fails). | pnpm |

## System overview

```
 Phone (Expo) / Desktop (Tauri + Expo web) / Web           Cloud
┌───────────────────────────────┐                    ┌──────────────────────────┐
│ UI (React Native / RN-web)    │                    │ Neon Postgres            │
│   reads and writes locally    │                    │ chats, items, blobs      │
│ SQLite copy + FTS5 search     │                    │ + version per user       │
│ outbox (pending mutations)    │                    │ (source of truth)        │
│ Media cache (thumbs, files)   │                    └────────────▲─────────────┘
└─┬───┬─────────┬─────────▲─────┘                                 │ SQL
  │   │ push    │ pull    │ "poke"  ┌──────────────────────────┐  │
  │   │ (HTTP)  │ (HTTP)  │ (WS)    │ Hono API (CF Workers)    │──┘
  │   └─────────┴─────────┼────────►│ /v1/sync/push, /pull     │
  │                       │         │ /v1/sync/ws              │──┐ queue → thumbnails,
  │                       │         │ /v1/blobs/presign …      │  │ link previews (later: AI tags)
  │                       │         └────────────┬─────────────┘  │
  │                       │      poke(version)   ▼                │
  │                       │         ┌──────────────────────────┐  │
  │                       └─────────│ UserSync Durable Object  │  │
  │                                 │ (one per user, holds     │  │
  │                                 │  device WebSockets)      │  │
  │                                 └──────────────────────────┘  │
  │ PUT bytes directly (presigned URL)                            ▼
  └─────────────────────────────────────────────────►┌──────────────────────────┐
                                                     │ Cloudflare R2            │
                                                     │ original files + thumbs  │
                                                     └──────────────────────────┘
```

## Storage model: metadata vs. bytes

There's no separate database per content type. The split is between **metadata** and **bytes**:

| Content | Where it lives |
|---|---|
| Text | Directly in `items.text` (Postgres, synced to device SQLite) |
| Link | `items.meta` JSONB: url, title, description, site_name, favicon. The preview image is copied into R2 (`image_blob_id`). |
| Photo / video / audio / file | Bytes in R2. One `blobs` row (hash, mime, size, dimensions, duration, thumbnail key, status). The `items` row points to it with `blob_id`. |
| Search index | Server: Postgres `tsvector` column with a GIN index (later pg_trgm and pgvector). Device: SQLite FTS5 for offline search. |
| Media on device | Thumbnails downloaded eagerly; full files fetched when opened, then cached. |

The schema is in [`services/api/migrations/`](../services/api/migrations/) (`0001_init.sql`, `0002_sync.sql`), and matching TypeScript types are in [`packages/core/src/index.ts`](../packages/core/src/index.ts).

```
chats         (id uuidv7, user_id, title, emoji, color, pinned, sort_key, version, created/updated/deleted_at)
items         (id uuidv7, user_id, chat_id, kind[text|link|image|video|audio|file], text, meta jsonb,
               blob_id, reply_to_id, starred, device_id, version, created/updated/deleted_at, search tsvector)
blobs         (id uuidv5(user_id:sha256), user_id, sha256, r2_key, mime, size, width, height, duration_ms,
               thumb_r2_key, status[pending|uploaded|ready|failed], version, created_at, updated_at)
sync_users    (user_id, version)                 -- per-user version counter
sync_clients  (client_id, user_id, last_mutation_id)  -- one per device installation
```

Rules for the data model:

- **Ids are UUIDv7 generated on the device**, so items can be created offline and sort by time. The server never assigns ids.
- **Deletes are soft** (`deleted_at`), so deletions sync. A cleanup job can purge rows and R2 objects later.
- **Every row has `user_id` and `version`.** Pulls return only the signed-in user's rows, and the API checks ownership on every write. A trigger stamps `version` and `updated_at`; clients never set them.
- **Blobs are content-addressed** (`unique(user_id, sha256)`). The blob id is a UUIDv5 of `user_id:sha256`, so two devices adding the same file offline produce the same id. Forwarding the same video to two chats stores it once.
- **R2 key layout:** `u/{user_id}/b/{sha256}` for originals and `u/{user_id}/t/{sha256}.webp` for thumbnails.

## Main flows

**Sending text or a link**
1. In one local transaction, the client writes the `items` row to SQLite and appends an `insert` mutation to the outbox. It appears instantly, even offline.
2. When online, the device pushes the outbox to `POST /v1/sync/push`. The API applies it in one transaction, and the trigger stamps the new version.
3. The API calls `poke(version)` on the user's `UserSync` Durable Object, which tells every connected device to pull (about a second end to end).
4. For links, the API (or a queue job) unfurls the URL and updates `items.meta`. That bumps the version and pokes again, so the preview syncs everywhere.

**Sending a photo, video or file**
1. The client hashes the file (sha256) and writes a `blobs` row (`status = pending`) and an `items` row locally, both queued as mutations. The UI shows the local file straight away.
2. `POST /v1/blobs/presign` returns a presigned R2 PUT URL, or a multipart upload for big videos. If the same hash was already uploaded, it skips the upload.
3. The client uploads directly to R2 in the background (resumable for videos).
4. `POST /v1/blobs/:id/complete` sets `status = uploaded` and queues thumbnail generation, which then sets `status = ready`.
5. Each status change bumps the version and pokes. Other devices pull the rows, show the thumbnail, and download the original when opened.

**Sharing in from another app (mobile)**
Use `expo-share-intent` (config plugin) to receive shared URLs, text and files, then show a chat picker and send. This needs a development build, not Expo Go.

**Desktop extras (Tauri)**
- Tray icon and a global hotkey for a quick-send window (`tauri-plugin-global-shortcut`).
- Dropping files onto the window starts an upload.
- "Save to disk" (`tauri-plugin-fs` / `tauri-plugin-dialog`).

## Sync protocol

Our own sync, in the style of Replicache's push/pull, simplified because each dataset belongs to one user. The types are in [`packages/core/src/index.ts`](../packages/core/src/index.ts), and the server pieces are in [`0002_sync.sql`](../services/api/migrations/0002_sync.sql) and [`services/api/src`](../services/api/src).

### Versions (server)

- `sync_users.version` is a per-user counter. The `bump_sync_version` trigger on `chats`, `items` and `blobs` increments it on every insert or update and stamps the row's `version` and `updated_at`.
- Incrementing it locks the user's `sync_users` row until commit. A user's writes are therefore serialized, and versions become visible in commit order. "Rows with `version > cursor`" never skips a row that commits late, which a global sequence can do.
- Every writer goes through the trigger: pushes, link previews, thumbnail jobs. Whatever writes must then call `poke`.
- Versions are unique per user across all three tables, so one cursor covers everything.

### Device state (client SQLite)

- The same `chats`, `items` and `blobs` tables (with `version`), plus FTS5 for search.
- `outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, table, op, row_id, data JSON)`. The outbox id is the mutation id, increasing per client.
- `sync_state`: `client_id` (generated on first launch), `cursor` (highest version applied), `user_id`.
- **A local write** is one SQLite transaction: apply the change to the table, and append the mutation to the outbox. The UI re-renders from SQLite through a change listener.

### Push: `POST /v1/sync/push` (PushRequest → PushResponse)

The device sends up to ~100 outbox entries in order. The server, in one transaction:
1. Upserts `sync_clients(client_id, user_id)` and locks it (`select … for update`). If the client belongs to another user, return 403.
2. Skips mutations with `id <= last_mutation_id`; they were already applied, which makes retries safe. A gap (`id > last + 1`) means an error, and the client resends from its oldest entry.
3. Applies each mutation:
   - `insert`: `insert … on conflict (id) do nothing`.
   - `update`: `update … set <allowed columns> where id = $id and user_id = $user` (last write wins, per column).
   - Every mutation goes through a per-table column allowlist. `user_id`, `version`, `updated_at`, `r2_key` and `status` are server-owned.
   - Foreign rows must belong to the user (for example, the `items.chat_id` chat).
   - A mutation that fails validation is skipped but still counted, so one bad entry can't block the outbox forever. Log it.
4. Saves the new `last_mutation_id`, commits, then calls `USER_SYNC.get(idFromName(user_id)).poke(newVersion)`.

The device then deletes outbox entries with `id <= last_mutation_id`.

### Pull: `POST /v1/sync/pull` (PullRequest → PullResponse)

- On the server, in one **REPEATABLE READ, read-only** transaction, so the rows and `last_mutation_id` come from the same snapshot:
  - query each table for `user_id = $user and version > $cursor order by version limit $limit`;
  - merge the results and keep the lowest `limit` versions;
  - `cursor` is the last version returned, and `more` says whether rows were cut;
  - also read this client's `last_mutation_id`.
- On the device, in one SQLite transaction:
  1. Delete outbox entries with `id <= last_mutation_id` (the returned rows already include them).
  2. Upsert each returned row whose version is newer than the local one. **Skip rows that still have pending outbox entries**: the local optimistic state wins until the push is acknowledged, and the next pull brings the server's row.
  3. Save the new `cursor`. If `more`, pull again.
- **When to pull:** app start, coming back online, returning to the foreground, after every push, and on every poke.

### Poke: `GET /v1/sync/ws` → `UserSync` Durable Object

- After authenticating, the Worker forwards the WebSocket upgrade to the user's object (`idFromName(user_id)`). It uses the Hibernation API, so idle sockets cost nothing.
- `poke(version)` sends `{"type":"poke","version":N}` to every connected device. It carries no row data; devices always pull over HTTP.
- Browsers can't set headers on a WebSocket, so the token goes in `Sec-WebSocket-Protocol` (never in the URL). Devices send `ping` about every 30 seconds and reconnect with backoff.
- Mobile apps drop the socket in the background and pull when they return to the foreground. A silent push notification to trigger a pull can come later.

### Auth

- Every sync route takes the Neon Auth (Better Auth) JWT as `Authorization: Bearer …`.
- The Worker verifies it against `NEON_AUTH_JWKS_URL` (for example with `jose`), caching the key set. `user_id` is the token's `sub`.

### Edge cases to handle

- **Signing out:** wipe the local database (tables, outbox, cursor) on sign-out or when the user changes.
- **Cursor ahead of the server** (for example after a database restore): the server returns 409, and the device resets its cursor to 0 and pulls everything. Pending outbox entries are kept.
- **Large first sync:** paging handles it. Show progress from `more`.
- **Purging soft-deleted rows later:** a cleanup job can only remove rows every device has seen. Keep tombstones for at least N days, and make a device whose cursor is older than that do a full resync.

### Local SQLite per platform

- **iOS/Android:** `expo-sqlite`.
- **Web:** `expo-sqlite`'s web (wasm/OPFS) support.
- **Tauri desktop:** SQLite in the Rust shell (rusqlite, bundled, with FTS5) behind the same `LocalDb` interface, through IPC commands (`apps/desktop/src-tauri/src/db.rs`). Decided 2026-12-20 after testing: WebKitGTK's OPFS backend rejects `createSyncAccessHandle()` ("Backend does not support this operation"), which expo-sqlite's web storage needs. Used on every desktop OS so the three behave the same.
- **Optional ORM:** Drizzle (`drizzle-orm/expo-sqlite` with `useLiveQuery`) works well on the client.

## Repository layout

```
chatdrive/
├── apps/
│   ├── app/            Expo app (iOS, Android, web). Routes in src/app/. Package: @chatdrive/app
│   └── desktop/        Tauri 2 shell. src-tauri/ loads the Expo dev server (:8081) or apps/app/dist
├── packages/
│   └── core/           Shared domain types and sync protocol types (later: the client sync engine)
├── services/
│   └── api/            Hono API on Cloudflare Workers, R2 binding BLOBS, UserSync Durable Object, SQL migrations
├── docs/               IDEA.md, ARCHITECTURE.md
├── bunfig.toml         linker = "hoisted" (needed for Expo)
└── turbo.json
```

## Identifiers and infrastructure

Secrets are **not** in the repo. They live in `services/api/.dev.vars` (Worker secrets) and `services/api/.env` (account id and the object-scoped R2 token, deliberately not named `CLOUDFLARE_API_TOKEN` so wrangler uses your OAuth login), both gitignored. For production, set them with `bunx wrangler secret put NAME`.

| What | Value |
|---|---|
| Expo slug / scheme | `chatdrive` / `chatdrive://` |
| EAS project | id `d45dcb3f-0281-46c0-8d01-d53e6352d635`, owner `zudlab` (linked in `apps/app/app.json`) |
| App identifier | `com.zudlabs.chatdrive`: iOS bundle id, Android package, and Tauri identifier |
| Neon project | `chatdrive`, id `sweet-river-54909660`, org ZudLabs, region `aws-ap-southeast-1` (Singapore, the closest to India), Postgres 18, logical replication **on** |
| Neon branch / database | `main` (`br-rough-darkness-bitgsv84`) / `neondb`. Migrations `0001_init.sql` to `0003_sync_push.sql` applied (also on the `test` branch). Logical replication is on (left over from the PowerSync plan, harmless; it can't be turned off). `0003` dropped the unused publication `powersync`. |
| Neon Auth | Better Auth. Base URL `https://ep-hidden-flower-bi0byz60.neonauth.c-5.ap-southeast-1.aws.neon.tech/neondb/auth`; JWKS at `…/auth/.well-known/jwks.json`. Users are mirrored into `neon_auth.users_sync`. |
| R2 bucket | `chatdrive` in account `67bd6b8225a9fd2bc26b20efe8c831a1`; S3 endpoint `https://67bd6b8225a9fd2bc26b20efe8c831a1.r2.cloudflarestorage.com` |
| R2 credentials | S3 access key pair (verified: can list the bucket) and an R2 API token scoped to object access. The token can't manage buckets or deploy Workers; wrangler uses an OAuth login for that (`bunx wrangler login`). |
| R2 CORS | `services/api/r2-cors.json`: GET/PUT/HEAD from `http://localhost:8081` and the Tauri origins; exposes `ETag` for multipart uploads. Add the production web origin later. |
| API Worker | `chatdrive-api`, deployed 2026-12-20 at `https://chatdrive-api.om-67b.workers.dev` (Workers free plan). Secrets come from `.dev.vars` (`bunx wrangler deploy --secrets-file .dev.vars`), so production uses Neon `main`. `apps/app/eas.json` points the `preview` and `production` builds at it. |
| GitHub | `github.com/ommgh/chatdrive`, branch `master` (SSH remote) |

## Expected cost (personal use)

Neon free tier + Workers free tier (Durable Objects with hibernating WebSockets fit in it) + R2 (20 GB ≈ $0.30/month, no egress charges) ≈ **$0–1 per month**.
