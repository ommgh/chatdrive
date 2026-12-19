import { AwsV4Signer } from "aws4fetch";

// R2 through its S3-compatible API: presigned URLs (devices upload and download bytes straight
// to R2, never through the Worker) and multipart uploads. Signing is local HMAC work; only the
// multipart calls go over the network.
//
// Simple reads, writes and HEADs from the Worker use the BLOBS binding instead. In `wrangler dev`
// the binding is `remote: true` (wrangler.jsonc), so it sees the same bucket presigned URLs write
// to.

export type R2Env = Pick<Env, "R2_ACCESS_KEY_ID" | "R2_SECRET_ACCESS_KEY" | "R2_S3_ENDPOINT" | "R2_BUCKET">;

/** Presigned upload URLs stay valid this long. */
export const PUT_EXPIRES_S = 60 * 60;
/** Multipart part URLs get longer, so a big video on a slow link can finish. */
export const MULTIPART_EXPIRES_S = 24 * 60 * 60;
/** Download URLs are signed at the start of a 30-minute window and last 90 minutes, so the same
 *  URL comes back for 30 minutes (HTTP caches can reuse it) and stays valid at least 60 more. */
export const GET_WINDOW_S = 30 * 60;
export const GET_EXPIRES_S = 90 * 60;

export const MIB = 1024 * 1024;
/** Part size for multipart uploads (R2: every part but the last must be the same size, ≥ 5 MiB). */
export const PART_SIZE = 16 * MIB;
const MAX_PARTS = 10_000;

/** Encode an R2 key as a URL path, keeping the slashes. */
function keyPath(key: string): string {
  return key.split("/").map(encodeURIComponent).join("/");
}

export function objectUrl(env: R2Env, key: string): URL {
  const base = env.R2_S3_ENDPOINT.replace(/\/+$/, "");
  return new URL(`${base}/${encodeURIComponent(env.R2_BUCKET)}/${keyPath(key)}`);
}

/** aws4fetch date format: YYYYMMDDTHHMMSSZ */
function amzDate(d: Date): string {
  return d.toISOString().replace(/[:-]|\.\d{3}/g, "");
}

export interface PresignOptions {
  method: "GET" | "PUT" | "HEAD";
  key: string;
  expiresIn: number;
  /** Headers the request must carry; they are signed, so the client must send exactly these. */
  headers?: Record<string, string>;
  /** Extra query parameters (signed), e.g. partNumber/uploadId or response-content-disposition. */
  query?: Record<string, string>;
  /** Signing time; defaults to now. */
  signedAt?: Date;
}

export async function presignUrl(env: R2Env, opts: PresignOptions): Promise<string> {
  const url = objectUrl(env, opts.key);
  for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, v);
  url.searchParams.set("X-Amz-Expires", String(opts.expiresIn));
  const signer = new AwsV4Signer({
    method: opts.method,
    url: url.toString(),
    headers: opts.headers ?? {},
    accessKeyId: env.R2_ACCESS_KEY_ID,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    service: "s3",
    region: "auto",
    signQuery: true,
    // aws4fetch skips content-type by default; we sign it so uploads must use the blob's mime.
    allHeaders: true,
    datetime: amzDate(opts.signedAt ?? new Date()),
  });
  const signed = await signer.sign();
  return signed.url.toString();
}

/** Base64 of a hex string (for x-amz-checksum-sha256, which takes the digest in base64). */
export function hexToBase64(hex: string): string {
  let bin = "";
  for (let i = 0; i < hex.length; i += 2) bin += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
  return btoa(bin);
}

/** Part size and count for a multipart upload of `size` bytes. */
export function partLayout(size: number): { partSize: number; partCount: number } {
  let partSize = PART_SIZE;
  if (Math.ceil(size / partSize) > MAX_PARTS) partSize = Math.ceil(size / MAX_PARTS / MIB) * MIB;
  return { partSize, partCount: Math.max(1, Math.ceil(size / partSize)) };
}

/** Signed (header-auth) S3 request from the Worker. */
async function s3(
  env: R2Env,
  method: string,
  key: string,
  query: Record<string, string>,
  init: { headers?: Record<string, string>; body?: string } = {},
): Promise<Response> {
  const url = objectUrl(env, key);
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
  const signer = new AwsV4Signer({
    method,
    url: url.toString(),
    headers: init.headers ?? {},
    body: init.body,
    accessKeyId: env.R2_ACCESS_KEY_ID,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    service: "s3",
    region: "auto",
  });
  const signed = await signer.sign();
  return fetch(signed.url, { method: signed.method, headers: signed.headers, body: signed.body as BodyInit | undefined });
}

function xmlTag(xml: string, tag: string): string | null {
  const m = new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(xml);
  return m ? m[1]! : null;
}

export class S3Error extends Error {
  constructor(
    public status: number,
    public code: string | null,
    message: string,
  ) {
    super(message);
  }
}

async function s3Error(res: Response, what: string): Promise<S3Error> {
  const body = await res.text().catch(() => "");
  const code = xmlTag(body, "Code");
  return new S3Error(res.status, code, `${what} failed: ${res.status} ${code ?? ""} ${xmlTag(body, "Message") ?? ""}`.trim());
}

/** CreateMultipartUpload. Returns the upload id. */
export async function createMultipartUpload(env: R2Env, key: string, contentType: string): Promise<string> {
  const res = await s3(env, "POST", key, { uploads: "" }, { headers: { "Content-Type": contentType } });
  if (!res.ok) throw await s3Error(res, "CreateMultipartUpload");
  const uploadId = xmlTag(await res.text(), "UploadId");
  if (!uploadId) throw new S3Error(res.status, null, "CreateMultipartUpload: no UploadId in response");
  return uploadId;
}

function xmlEscape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** CompleteMultipartUpload. Throws S3Error (code "NoSuchUpload" once it has already completed). */
export async function completeMultipartUpload(
  env: R2Env,
  key: string,
  uploadId: string,
  parts: { part_number: number; etag: string }[],
): Promise<void> {
  const sorted = [...parts].sort((a, b) => a.part_number - b.part_number);
  const body =
    "<CompleteMultipartUpload>" +
    sorted
      .map((p) => {
        const etag = p.etag.startsWith('"') ? p.etag : `"${p.etag}"`;
        return `<Part><PartNumber>${p.part_number}</PartNumber><ETag>${xmlEscape(etag)}</ETag></Part>`;
      })
      .join("") +
    "</CompleteMultipartUpload>";
  const res = await s3(env, "POST", key, { uploadId }, { headers: { "Content-Type": "application/xml" }, body });
  const text = await res.text();
  // S3 can answer 200 with an <Error> body.
  if (!res.ok || text.includes("<Error>")) {
    const code = xmlTag(text, "Code");
    throw new S3Error(res.status, code, `CompleteMultipartUpload failed: ${res.status} ${code ?? ""} ${xmlTag(text, "Message") ?? ""}`.trim());
  }
}

/** RFC 6266 / RFC 5987 Content-Disposition for a download with a (possibly non-ASCII) filename. */
export function attachmentDisposition(filename: string | undefined | null): string {
  const name = (filename ?? "").replace(/[\r\n"\\/]/g, "_").trim().slice(0, 200);
  if (!name) return "attachment";
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/[%;]/g, "_");
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
