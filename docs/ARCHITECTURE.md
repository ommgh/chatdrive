# Chat Drive: architecture and tech stack decisions

Decided 2026-12-19. The product itself is described in [IDEA.md](./IDEA.md).

## Decisions

| # | Decision | Choice | Why | Rejected |
|---|---|---|---|---|
| 1 | Mobile | **Expo (SDK 58) + Expo Router**, React Native 0.88 | Native feel for long chats full of media. The share-sheet extension needs native code anyway. EAS handles builds and over-the-air updates. | Tauri mobile (a web page in a wrapper; weaker for this UI), Flutter |
| 2 | Web | **The same Expo app's web build** (react-native-web), `web.output: "single"` | One UI codebase. Works like WhatsApp Web. | A separate Next.js app |
| 3 | Desktop | **Tauri 2** wrapped around the Expo web build | Windows, macOS and Linux from one shell. ~10 MB installers. Native tray, global hotkeys, file drop, clipboard, and file-system access through Rust plugins. | Electron (heavier, fine fallback), React Native Windows/macOS (no Linux) |
| 4 | Database | **Neon Postgres** | Plain Postgres, serverless, free tier, branching, logical replication for PowerSync. Can be provisioned from Claude through the Neon MCP. | Supabase (also fine, but we only need Postgres and auth) |
| 5 | Auth | **Neon Auth** (managed Better Auth) | Sits next to the database; user ids live in Postgres. | Clerk, Supabase Auth |
| 6 | File storage | **Cloudflare R2** | S3-compatible, **no download (egress) fees**. This app's job is pulling the same files onto 3–4 devices, and on S3 that egress would be the biggest cost. About $0.015 per GB-month. | S3, Supabase Storage, Neon Object Storage |
| 7 | Sync | **PowerSync**: Postgres ↔ SQLite on every device | Mature, with Expo/React Native and web SDKs (the web SDK runs in the Tauri webview), self-hostable Open Edition, free cloud tier. | ElectricSQL (hosted cloud being wound down after the Databricks deal, Aug 2026; read-path only). Zero (query cache, not a full offline database). Hand-written sync. |
| 8 | API | **Hono on Cloudflare Workers** (+ Queues later) | Next to R2, cheap, quick to deploy. Handles writes, presigned upload URLs, link previews, and thumbnail jobs. | A Node server on Railway (still an option for ffmpeg video jobs) |
| 9 | End-to-end encryption | **Not in v1** | E2E would stop the server from searching, building link previews, making thumbnails, or AI tagging. Designed so it can be added later per blob. | — |
| 10 | Package manager and monorepo | **bun workspaces + Turborepo**, `linker = "hoisted"` | Expo/Metro need a hoisted `node_modules`; bun's default isolated linker duplicates native modules (expo-doctor fails). | pnpm |

## System overview

```
 Phone (Expo) / Desktop (Tauri + Expo web) / Web           Cloud
┌───────────────────────────────┐                    ┌──────────────────────────┐
│ UI (React Native / RN-web)    │   PowerSync stream │ Neon Postgres            │
│   reads and writes locally    │◄──────────────────►│ chats, items, blobs      │
│ SQLite copy + FTS5 search     │  (download changes)│ (source of truth)        │
│ Upload queue (local writes)   │──────┐             └────────────▲─────────────┘
│ Media cache (thumbs, files)   │      │ upload ops               │ writes
└──────────────┬────────────────┘      ▼                          │
               │               ┌──────────────────────────┐       │
               │               │ Hono API (CF Workers)    │───────┘
               │               │ /v1/sync/upload          │
               │               │ /v1/blobs/presign        │──┐ queue → thumbnails,
               │               │ /v1/blobs/:id/complete   │  │ link previews (later: AI tags)
               │               │ /v1/links/unfurl         │  │
               │               └──────────────────────────┘  │
               │ PUT bytes directly (presigned URL)          ▼
               └────────────────────────────────────►┌──────────────────────────┐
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

The schema is in [`services/api/migrations/0001_init.sql`](../services/api/migrations/0001_init.sql), and matching TypeScript types are in [`packages/core/src/index.ts`](../packages/core/src/index.ts).

```
chats  (id uuidv7, user_id, title, emoji, color, pinned, sort_key, created/updated/deleted_at)
items  (id uuidv7, user_id, chat_id, kind[text|link|image|video|audio|file], text, meta jsonb,
        blob_id, reply_to_id, starred, device_id, created/updated/deleted_at, search tsvector)
blobs  (id, user_id, sha256, r2_key, mime, size, width, height, duration_ms, thumb_r2_key,
        status[pending|uploaded|ready|failed])
```

Rules for the data model:

- **Ids are UUIDv7 generated on the device**, so items can be created offline and sort by time. The server never assigns ids.
- **Deletes are soft** (`deleted_at`), so deletions sync. A cleanup job can purge rows and R2 objects later.
- **Every row has `user_id`.** PowerSync sync streams sync only the signed-in user's rows, and the API checks ownership on every write.
- **Blobs are content-addressed** (`unique(user_id, sha256)`). Forwarding the same video to two chats stores it once.
- **R2 key layout:** `u/{user_id}/b/{sha256}` for originals and `u/{user_id}/t/{sha256}.webp` for thumbnails.

## Main flows

**Sending text or a link**
1. The client writes an `items` row to local SQLite, so it appears instantly, even offline.
2. PowerSync's upload queue sends the operation to `POST /v1/sync/upload`. The API checks the user and writes to Postgres.
3. Postgres changes go through logical replication to PowerSync, which streams them to the user's other devices (about a second).
4. For links, the API (or a queue job) unfurls the URL and updates `items.meta`; the update syncs back.

**Sending a photo, video or file**
1. The client hashes the file (sha256) and writes a `blobs` row (`status = pending`) and an `items` row locally. The UI shows the local file straight away.
2. `POST /v1/blobs/presign` returns a presigned R2 PUT URL, or a multipart upload for big videos. If the same hash was already uploaded, it skips the upload.
3. The client uploads directly to R2 in the background (resumable for videos).
4. `POST /v1/blobs/:id/complete` sets `status = uploaded` and queues thumbnail generation, which then sets `status = ready`.
5. Other devices sync the rows, show the thumbnail, and download the original when opened.

**Sharing in from another app (mobile)**
Use `expo-share-intent` (config plugin) to receive shared URLs, text and files, then show a chat picker and send. This needs a development build, not Expo Go.

**Desktop extras (Tauri)**
- Tray icon and a global hotkey for a quick-send window (`tauri-plugin-global-shortcut`).
- Dropping files onto the window starts an upload.
- "Save to disk" (`tauri-plugin-fs` / `tauri-plugin-dialog`).

## Repository layout

```
chatdrive/
├── apps/
│   ├── app/            Expo app (iOS, Android, web). Routes in src/app/. Package: @chatdrive/app
│   └── desktop/        Tauri 2 shell. src-tauri/ loads the Expo dev server (:8081) or apps/app/dist
├── packages/
│   └── core/           Shared domain types (and later: schema validation, PowerSync schema, sync helpers)
├── services/
│   └── api/            Hono API on Cloudflare Workers, R2 binding BLOBS, SQL migrations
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
| Tauri identifier | `com.ommgh.chatdrive` (placeholder; change before the first release if you prefer a domain) |
| iOS bundle id / Android package | Not set yet. Pick one before the first `eas build` (suggest matching the Tauri identifier). |
| Neon project | `chatdrive`, id `sweet-river-54909660`, org ZudLabs, region `aws-ap-southeast-1` (Singapore, the closest to India), Postgres 18, logical replication **on** |
| Neon branch / database | `main` (`br-rough-darkness-bitgsv84`) / `neondb`. Migration `0001_init.sql` applied; publication `powersync` exists. |
| Neon Auth | Better Auth. Base URL `https://ep-hidden-flower-bi0byz60.neonauth.c-5.ap-southeast-1.aws.neon.tech/neondb/auth`; JWKS at `…/auth/.well-known/jwks.json`. Users are mirrored into `neon_auth.users_sync`. |
| R2 bucket | `chatdrive` in account `67bd6b8225a9fd2bc26b20efe8c831a1`; S3 endpoint `https://67bd6b8225a9fd2bc26b20efe8c831a1.r2.cloudflarestorage.com` |
| R2 credentials | S3 access key pair (verified: can list the bucket) and an R2 API token scoped to object access. The token can't manage buckets or deploy Workers; wrangler uses an OAuth login for that (`bunx wrangler login`). |
| R2 CORS | `services/api/r2-cors.json`: GET/PUT/HEAD from `http://localhost:8081` and the Tauri origins; exposes `ETag` for multipart uploads. Add the production web origin later. |
| GitHub | `github.com/ommgh/chatdrive`, branch `master` (SSH remote) |

## Expected cost (personal use)

Neon free tier + PowerSync free tier + Workers free tier + R2 (20 GB ≈ $0.30/month, no egress charges) ≈ **$0–1 per month**.
