# Chat Drive

A personal drive with a chat interface. Make chats (folders), send them anything (text, links, photos, videos, files), and get it on every device: Android, iOS, Windows, macOS, Linux, and web.

- **Idea, research and scope:** [docs/IDEA.md](docs/IDEA.md)
- **Architecture and stack decisions:** [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)

## Stack

Expo (mobile + web) · Tauri 2 (desktop) · Neon Postgres + Neon Auth · Cloudflare R2 · our own push/pull sync (SQLite on device, Durable Object pokes) · Hono on Cloudflare Workers · bun + Turborepo

## Development

```bash
bun install            # from the repo root

bun run app            # Expo dev server (press a / i / w for Android / iOS / web)
bun run desktop        # Tauri desktop window (starts the Expo dev server itself)
bun run api            # API on wrangler dev
bun run typecheck
```

Desktop on Linux needs `webkit2gtk-4.1` and a Rust toolchain. See the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).
