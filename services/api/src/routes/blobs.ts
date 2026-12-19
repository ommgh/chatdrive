import {
  MULTIPART_THRESHOLD,
  isUuid,
  thumbR2Key,
  type ApiError,
  type Blob,
  type BlobUrlResponse,
  type BlobVariant,
  type CompleteRequest,
  type CompleteResponse,
  type PresignRequest,
  type PresignResponse,
} from "@chatdrive/core";
import { Hono, type Context } from "hono";
import { query } from "../db";
import {
  GET_EXPIRES_S,
  GET_WINDOW_S,
  MIB,
  MULTIPART_EXPIRES_S,
  PUT_EXPIRES_S,
  S3Error,
  attachmentDisposition,
  completeMultipartUpload,
  createMultipartUpload,
  hexToBase64,
  partLayout,
  presignUrl,
} from "../r2";
import { poke } from "../sync/poke";
import type { AppEnv } from "../types";

// File uploads straight to R2 (docs/ARCHITECTURE.md, "Sending a photo, video or file").
// Order on the device: blob + item rows written locally → pushed (so the blobs row exists here,
// status 'pending', r2_key set by push) → POST /presign → PUT bytes to R2 → POST /:id/complete.
// Thumbnails are made on the device and uploaded the same way with variant "thumb".
export const blobRoutes = new Hono<AppEnv>();

export const THUMB_MIMES = ["image/webp", "image/jpeg", "image/png"] as const;
export const THUMB_MAX_BYTES = 2 * MIB;

type Ctx = Context<AppEnv>;

function fail(c: Ctx, status: 400 | 404 | 409 | 502, code: string, error: string) {
  return c.json<ApiError>({ error, code }, status);
}

interface BlobRow {
  id: string;
  user_id: string;
  sha256: string;
  r2_key: string;
  mime: string;
  size: string | number;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  thumb_r2_key: string | null;
  status: Blob["status"];
  version: string | number;
  created_at: Date | string;
  updated_at: Date | string;
}

const ts = (v: Date | string) => (v instanceof Date ? v.toISOString() : v);

/** Postgres row → API Blob (bigint columns come back as strings). */
export function toBlob(r: BlobRow): Blob {
  return {
    id: r.id,
    user_id: r.user_id,
    sha256: r.sha256,
    r2_key: r.r2_key,
    mime: r.mime,
    size: Number(r.size),
    width: r.width,
    height: r.height,
    duration_ms: r.duration_ms,
    thumb_r2_key: r.thumb_r2_key,
    status: r.status,
    version: Number(r.version),
    created_at: ts(r.created_at),
    updated_at: ts(r.updated_at),
  };
}

async function loadBlob(env: Env, userId: string, id: string): Promise<BlobRow | null> {
  const rows = await query<BlobRow & Record<string, unknown>>(env, "select * from blobs where id = $1 and user_id = $2", [id, userId]);
  return rows[0] ?? null;
}

function parseVariant(v: unknown): BlobVariant | null {
  if (v === undefined || v === null || v === "" || v === "original") return "original";
  if (v === "thumb") return "thumb";
  return null;
}

async function readJson<T>(c: Ctx): Promise<T | null> {
  try {
    const body = await c.req.json();
    return body && typeof body === "object" ? (body as T) : null;
  } catch {
    return null;
  }
}

const UPLOADABLE: Blob["status"][] = ["pending", "failed"];

// ---------------------------------------------------------------------------
// POST /v1/blobs/presign
// ---------------------------------------------------------------------------
blobRoutes.post("/presign", async (c) => {
  const userId = c.var.userId;
  const body = await readJson<PresignRequest>(c);
  if (!body || !isUuid(body.blob_id)) return fail(c, 400, "invalid_request", "blob_id must be a uuid");
  const variant = parseVariant(body.variant);
  if (!variant) return fail(c, 400, "invalid_request", "variant must be original or thumb");

  const row = await loadBlob(c.env, userId, body.blob_id);
  if (!row) return fail(c, 404, "blob_not_found", "no such blob; push the blobs row first, then retry");

  if (variant === "thumb") {
    const mime = body.mime;
    const size = body.size;
    if (typeof mime !== "string" || !(THUMB_MIMES as readonly string[]).includes(mime)) {
      return fail(c, 400, "invalid_thumb", `thumb mime must be one of ${THUMB_MIMES.join(", ")}`);
    }
    if (typeof size !== "number" || !Number.isInteger(size) || size <= 0 || size > THUMB_MAX_BYTES) {
      return fail(c, 400, "invalid_thumb", `thumb size must be 1..${THUMB_MAX_BYTES} bytes`);
    }
    const key = thumbR2Key(userId, row.sha256);
    if (row.thumb_r2_key) return c.json<PresignResponse>({ status: "exists" });
    const head = await c.env.BLOBS.head(key);
    if (head && head.size > 0 && head.size <= THUMB_MAX_BYTES) return c.json<PresignResponse>({ status: "exists" });
    const headers = { "Content-Type": mime };
    const url = await presignUrl(c.env, { method: "PUT", key, expiresIn: PUT_EXPIRES_S, headers });
    return c.json<PresignResponse>({ status: "upload", url, headers, expires_at: new Date(Date.now() + PUT_EXPIRES_S * 1000).toISOString() });
  }

  // Original bytes.
  if (!UPLOADABLE.includes(row.status)) return c.json<PresignResponse>({ status: "exists" });
  const size = Number(row.size);
  const head = await c.env.BLOBS.head(row.r2_key);
  if (head && head.size === size) return c.json<PresignResponse>({ status: "exists" });

  if (size < MULTIPART_THRESHOLD) {
    // The checksum header makes R2 verify the bytes hash to blobs.sha256, so a blob id can only
    // ever point at the content it names.
    const headers = { "Content-Type": row.mime, "x-amz-checksum-sha256": hexToBase64(row.sha256) };
    const url = await presignUrl(c.env, { method: "PUT", key: row.r2_key, expiresIn: PUT_EXPIRES_S, headers });
    return c.json<PresignResponse>({ status: "upload", url, headers, expires_at: new Date(Date.now() + PUT_EXPIRES_S * 1000).toISOString() });
  }

  const { partSize, partCount } = partLayout(size);
  const uploadId = await createMultipartUpload(c.env, row.r2_key, row.mime);
  const signedAt = new Date();
  const parts = await Promise.all(
    Array.from({ length: partCount }, async (_, i) => ({
      part_number: i + 1,
      url: await presignUrl(c.env, {
        method: "PUT",
        key: row.r2_key,
        expiresIn: MULTIPART_EXPIRES_S,
        query: { partNumber: String(i + 1), uploadId },
        signedAt,
      }),
    })),
  );
  return c.json<PresignResponse>({
    status: "multipart",
    upload_id: uploadId,
    part_size: partSize,
    parts,
    expires_at: new Date(signedAt.getTime() + MULTIPART_EXPIRES_S * 1000).toISOString(),
  });
});

// ---------------------------------------------------------------------------
// POST /v1/blobs/:id/complete
// ---------------------------------------------------------------------------
blobRoutes.post("/:id/complete", async (c) => {
  const userId = c.var.userId;
  const id = c.req.param("id");
  if (!isUuid(id)) return fail(c, 400, "invalid_request", "id must be a uuid");
  const body = (await readJson<CompleteRequest>(c)) ?? {};
  const variant = parseVariant(body.variant);
  if (!variant) return fail(c, 400, "invalid_request", "variant must be original or thumb");

  const row = await loadBlob(c.env, userId, id);
  if (!row) return fail(c, 404, "blob_not_found", "no such blob");

  let updated: BlobRow | undefined;

  if (variant === "thumb") {
    const key = thumbR2Key(userId, row.sha256);
    if (row.thumb_r2_key === key && row.status !== "uploaded") return c.json<CompleteResponse>({ blob: toBlob(row) });
    const head = await c.env.BLOBS.head(key);
    if (!head) return fail(c, 409, "not_uploaded", "thumbnail is not in storage yet");
    if (head.size > THUMB_MAX_BYTES) {
      await c.env.BLOBS.delete(key);
      return fail(c, 400, "invalid_thumb", `thumb is larger than ${THUMB_MAX_BYTES} bytes`);
    }
    const rows = await query<BlobRow & Record<string, unknown>>(
      c.env,
      `update blobs set thumb_r2_key = $3,
              status = case when status = 'uploaded' then 'ready'::blob_status else status end
        where id = $1 and user_id = $2
        returning *`,
      [id, userId, key],
    );
    updated = rows[0];
  } else {
    if (!UPLOADABLE.includes(row.status)) return c.json<CompleteResponse>({ blob: toBlob(row) });

    const mp = body.multipart;
    if (mp) {
      if (
        typeof mp.upload_id !== "string" ||
        !Array.isArray(mp.parts) ||
        mp.parts.length === 0 ||
        !mp.parts.every((p) => Number.isInteger(p?.part_number) && p.part_number > 0 && typeof p.etag === "string" && p.etag)
      ) {
        return fail(c, 400, "invalid_request", "multipart needs upload_id and parts [{part_number, etag}]");
      }
      try {
        await completeMultipartUpload(c.env, row.r2_key, mp.upload_id, mp.parts);
      } catch (err) {
        // NoSuchUpload on a retry means it already completed; the HEAD below decides.
        if (!(err instanceof S3Error && err.code === "NoSuchUpload")) {
          console.error("complete multipart", err);
          const msg = err instanceof Error ? err.message : String(err);
          return fail(c, err instanceof S3Error && err.status < 500 ? 400 : 502, "multipart_failed", msg);
        }
      }
    }

    const head = await c.env.BLOBS.head(row.r2_key);
    if (!head) return fail(c, 409, "not_uploaded", "file is not in storage yet");
    if (head.size !== Number(row.size)) {
      // Wrong bytes under this key: remove them so a fresh upload can start.
      await c.env.BLOBS.delete(row.r2_key);
      return fail(c, 409, "size_mismatch", `stored ${head.size} bytes, expected ${row.size}`);
    }
    const rows = await query<BlobRow & Record<string, unknown>>(
      c.env,
      `update blobs set status = case
                when (mime like 'image/%' or mime like 'video/%') and thumb_r2_key is null then 'uploaded'::blob_status
                else 'ready'::blob_status end
        where id = $1 and user_id = $2 and status in ('pending', 'failed')
        returning *`,
      [id, userId],
    );
    updated = rows[0];
  }

  if (!updated) {
    // Raced with another complete; return what is there now.
    const now = await loadBlob(c.env, userId, id);
    return c.json<CompleteResponse>({ blob: toBlob(now ?? row) });
  }
  const blob = toBlob(updated);
  c.executionCtx.waitUntil(poke(c.env, userId, blob.version).catch((err) => console.error("poke", err)));
  return c.json<CompleteResponse>({ blob });
});

// ---------------------------------------------------------------------------
// GET /v1/blobs/:id/url?variant=original|thumb&download=1&filename=…
// ---------------------------------------------------------------------------
blobRoutes.get("/:id/url", async (c) => {
  const userId = c.var.userId;
  const id = c.req.param("id");
  if (!isUuid(id)) return fail(c, 400, "invalid_request", "id must be a uuid");
  const variant = parseVariant(c.req.query("variant"));
  if (!variant) return fail(c, 400, "invalid_request", "variant must be original or thumb");

  const row = await loadBlob(c.env, userId, id);
  if (!row) return fail(c, 404, "blob_not_found", "no such blob");

  let key: string;
  const q: Record<string, string> = {};
  if (variant === "thumb") {
    if (!row.thumb_r2_key) return fail(c, 404, "no_thumb", "blob has no thumbnail");
    key = row.thumb_r2_key;
  } else {
    if (row.status !== "uploaded" && row.status !== "ready") return fail(c, 404, "not_uploaded", "file is not uploaded yet");
    key = row.r2_key;
    q["response-content-type"] = row.mime;
  }
  const download = c.req.query("download");
  if (download === "1" || download === "true") {
    q["response-content-disposition"] = attachmentDisposition(c.req.query("filename"));
  }

  const signedAt = new Date(Math.floor(Date.now() / (GET_WINDOW_S * 1000)) * GET_WINDOW_S * 1000);
  const url = await presignUrl(c.env, { method: "GET", key, expiresIn: GET_EXPIRES_S, query: q, signedAt });
  return c.json<BlobUrlResponse>({ url, expires_at: new Date(signedAt.getTime() + GET_EXPIRES_S * 1000).toISOString() });
});
