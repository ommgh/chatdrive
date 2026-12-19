import { blobIdFor, blobR2Key, isUuid, type LinkMeta } from "@chatdrive/core";
import { query } from "../db";
import { poke } from "../sync/poke";
import { sniffImage, type ImageInfo } from "./image";
import { parseHtml, type PagePreview } from "./parse";
import { blockedReason } from "./ssrf";

// Link previews, driven by the server (docs/ARCHITECTURE.md, "Sending text or a link", step 4).
// The push handler calls unfurlItems() in ctx.waitUntil() with the ids of link items it just
// inserted. For each item we fetch the page, parse Open Graph / Twitter / <title> tags (YouTube
// through oEmbed), copy the preview image into R2 as a blob, and merge the preview into
// items.meta. Each write goes through the bump_sync_version trigger; we poke once at the end.

export interface UnfurlOptions {
  /** Injected in tests. Defaults to the global fetch. */
  fetch?: typeof fetch;
  /** Per-request budget (page, then image), default 5 s. */
  timeoutMs?: number;
}

const MAX_REDIRECTS = 3;
const MAX_HTML_BYTES = 1024 * 1024;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const CONCURRENCY = 4;

const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept-Language": "en-US,en;q=0.9",
};

class Blocked extends Error {}

/** fetch() that re-checks the SSRF rules on every redirect hop. */
async function guardedFetch(
  url: string,
  accept: string,
  opts: UnfurlOptions,
  signal: AbortSignal,
): Promise<{ res: Response; url: string }> {
  const doFetch = opts.fetch ?? fetch;
  let current = url;
  for (let hop = 0; ; hop++) {
    const reason = blockedReason(current);
    if (reason) throw new Blocked(`${reason}: ${current}`);
    const res = await doFetch(current, { redirect: "manual", signal, headers: { ...BROWSER_HEADERS, Accept: accept } });
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location) {
      await res.body?.cancel().catch(() => {});
      if (hop >= MAX_REDIRECTS) throw new Error(`too many redirects: ${url}`);
      current = new URL(location, current).toString();
      continue;
    }
    return { res, url: current };
  }
}

/** Read at most `max` bytes. truncate: keep the first `max` bytes; else return null if larger. */
async function readLimited(res: Response, max: number, truncate: boolean): Promise<Uint8Array | null> {
  const declared = Number(res.headers.get("content-length"));
  if (!truncate && Number.isFinite(declared) && declared > max) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (total + value.byteLength > max) {
        if (!truncate) return null;
        chunks.push(value.subarray(0, max - total));
        total = max;
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

function isYouTube(u: URL): boolean {
  const h = u.hostname.toLowerCase();
  return h === "youtu.be" || h === "youtube.com" || h.endsWith(".youtube.com");
}

async function youTubePreview(url: string, opts: UnfurlOptions): Promise<PagePreview | null> {
  const signal = AbortSignal.timeout(opts.timeoutMs ?? 5000);
  const oembed = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(url)}`;
  const { res } = await guardedFetch(oembed, "application/json", opts, signal);
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  const body = await readLimited(res, 64 * 1024, false);
  if (!body) return null;
  const data = JSON.parse(new TextDecoder().decode(body)) as { title?: string; author_name?: string; thumbnail_url?: string };
  if (!data.title) return null;
  return {
    title: data.title,
    description: data.author_name,
    site_name: "YouTube",
    image_url: data.thumbnail_url,
    favicon_url: "https://www.youtube.com/favicon.ico",
  };
}

function filenameOf(u: string): string | undefined {
  try {
    const seg = new URL(u).pathname.split("/").filter(Boolean).pop();
    return seg ? decodeURIComponent(seg).slice(0, 300) : undefined;
  } catch {
    return undefined;
  }
}

/** Fetch a page and extract its preview. Returns null when there is nothing to show. */
export async function fetchPreview(url: string, opts: UnfurlOptions = {}): Promise<PagePreview | null> {
  const parsed = new URL(url);
  if (isYouTube(parsed)) {
    const yt = await youTubePreview(url, opts).catch((err) => {
      console.warn("unfurl: youtube oembed failed", url, String(err));
      return null;
    });
    if (yt) return yt;
  }

  const signal = AbortSignal.timeout(opts.timeoutMs ?? 5000);
  const { res, url: finalUrl } = await guardedFetch(url, "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8", opts, signal);
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  const type = (res.headers.get("content-type") ?? "").toLowerCase();
  if (type.startsWith("image/")) {
    await res.body?.cancel().catch(() => {});
    return { title: filenameOf(finalUrl), image_url: finalUrl };
  }
  if (!type.includes("html")) {
    await res.body?.cancel().catch(() => {});
    const title = filenameOf(finalUrl);
    return title ? { title } : null;
  }
  const bytes = await readLimited(res, MAX_HTML_BYTES, true);
  if (!bytes) return null;
  return parseHtml(new Response(bytes, { headers: { "content-type": type } }), finalUrl);
}

/** Fetch an image (≤ 5 MiB, PNG/JPEG/GIF/WebP/AVIF by its bytes). */
export async function fetchImage(url: string, opts: UnfurlOptions = {}): Promise<({ bytes: Uint8Array } & ImageInfo) | null> {
  const signal = AbortSignal.timeout(opts.timeoutMs ?? 5000);
  const { res } = await guardedFetch(url, "image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8", opts, signal);
  const type = (res.headers.get("content-type") ?? "").toLowerCase();
  if (!res.ok || type.startsWith("text/") || type.includes("svg")) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  const bytes = await readLimited(res, MAX_IMAGE_BYTES, false);
  if (!bytes || bytes.byteLength === 0) return null;
  const info = sniffImage(bytes);
  return info ? { bytes, ...info } : null;
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Copy a preview image into R2 as a blob. Returns its blob id and the version of a new row. */
async function storeImage(
  env: Env,
  userId: string,
  imageUrl: string,
  opts: UnfurlOptions,
): Promise<{ blobId: string; version: number | null } | null> {
  const img = await fetchImage(imageUrl, opts);
  if (!img) return null;
  const sha = await sha256Hex(img.bytes);
  const existing = await query<{ id: string; status: string }>(env, "select id, status from blobs where user_id = $1 and sha256 = $2", [userId, sha]);
  if (existing[0] && (existing[0].status === "uploaded" || existing[0].status === "ready")) {
    return { blobId: existing[0].id, version: null };
  }
  const key = blobR2Key(userId, sha);
  await env.BLOBS.put(key, img.bytes, { httpMetadata: { contentType: img.mime }, sha256: sha });
  if (existing[0]) return { blobId: existing[0].id, version: null }; // a pending upload of the same bytes; its complete finishes it
  const id = blobIdFor(userId, sha);
  const rows = await query<{ version: string }>(
    env,
    `insert into blobs (id, user_id, sha256, r2_key, mime, size, width, height, status)
     values ($1, $2, $3, $4, $5, $6, $7, $8, 'ready')
     on conflict do nothing
     returning version`,
    [id, userId, sha, key, img.mime, img.bytes.byteLength, img.width, img.height],
  );
  if (rows[0]) return { blobId: id, version: Number(rows[0].version) };
  // Lost a race with another writer: use whatever row holds this hash.
  const again = await query<{ id: string }>(env, "select id from blobs where user_id = $1 and sha256 = $2", [userId, sha]);
  return again[0] ? { blobId: again[0].id, version: null } : null;
}

/** Fields we write into items.meta (never `url`). */
type PreviewPatch = Omit<LinkMeta, "url">;

async function unfurlOne(env: Env, userId: string, itemId: string, url: string, opts: UnfurlOptions): Promise<number[]> {
  const versions: number[] = [];
  const preview = await fetchPreview(url, opts);
  if (!preview) return versions;

  const patch: PreviewPatch = {};
  if (preview.title) patch.title = preview.title;
  if (preview.description) patch.description = preview.description;
  if (preview.site_name) patch.site_name = preview.site_name;
  if (preview.favicon_url) patch.favicon_url = preview.favicon_url;
  if (preview.image_url) {
    try {
      const stored = await storeImage(env, userId, preview.image_url, opts);
      if (stored) {
        patch.image_blob_id = stored.blobId;
        if (stored.version !== null) versions.push(stored.version);
      }
    } catch (err) {
      console.warn("unfurl: preview image failed", preview.image_url, String(err));
    }
  }
  if (Object.keys(patch).length === 0) return versions;

  const rows = await query<{ version: string }>(
    env,
    `update items set meta = coalesce(meta, '{}'::jsonb) || $1::jsonb
      where id = $2 and user_id = $3 and deleted_at is null
      returning version`,
    [JSON.stringify(patch), itemId, userId],
  );
  if (rows[0]) versions.push(Number(rows[0].version));
  return versions;
}

/**
 * Unfurl link items (kind 'link' with meta.url and no preview yet) and write the previews into
 * items.meta. Never throws: failures are logged and the item keeps its bare URL.
 */
export async function unfurlItems(env: Env, userId: string, itemIds: string[], opts: UnfurlOptions = {}): Promise<void> {
  try {
    const ids = [...new Set(itemIds.filter(isUuid))];
    if (ids.length === 0) return;
    const rows = await query<{ id: string; meta: Record<string, unknown> | null }>(
      env,
      `select id, meta from items
        where id = any($1::uuid[]) and user_id = $2 and kind = 'link' and deleted_at is null`,
      [ids, userId],
    );
    const todo = rows.filter((r) => typeof r.meta?.url === "string" && !r.meta.title && !r.meta.image_blob_id);

    const versions: number[] = [];
    let next = 0;
    const worker = async () => {
      while (next < todo.length) {
        const row = todo[next++]!;
        const url = row.meta!.url as string;
        try {
          versions.push(...(await unfurlOne(env, userId, row.id, url, opts)));
        } catch (err) {
          console.warn("unfurl: failed", url, String(err));
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, todo.length) }, worker));

    if (versions.length > 0) await poke(env, userId, Math.max(...versions));
  } catch (err) {
    console.error("unfurl: unexpected error", err);
  }
}
