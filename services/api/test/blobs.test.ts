import { blobIdFor, blobR2Key, thumbR2Key, uuidv7, type Blob, type PresignResponse } from "@chatdrive/core";
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { Hono } from "hono";
import { query } from "../src/db";
import { attachmentDisposition, hexToBase64, partLayout, presignUrl, MIB } from "../src/r2";
import { blobRoutes } from "../src/routes/blobs";
import type { AppEnv } from "../src/types";

const R2 = {
  R2_ACCESS_KEY_ID: "AKIDEXAMPLE",
  R2_SECRET_ACCESS_KEY: "secretsecretsecret",
  R2_S3_ENDPOINT: "https://acct123.r2.cloudflarestorage.com",
  R2_BUCKET: "chatdrive",
};

describe("presign helpers", () => {
  test("presigned PUT has the S3 v4 query shape and signs content-type", async () => {
    const signedAt = new Date("2026-12-19T10:00:00Z");
    const url = new URL(
      await presignUrl(R2, {
        method: "PUT",
        key: "u/user 1/b/abc",
        expiresIn: 3600,
        headers: { "Content-Type": "image/jpeg", "x-amz-checksum-sha256": "AAAA" },
        signedAt,
      }),
    );
    expect(url.origin).toBe("https://acct123.r2.cloudflarestorage.com");
    expect(url.pathname).toBe("/chatdrive/u/user%201/b/abc");
    const q = url.searchParams;
    expect(q.get("X-Amz-Algorithm")).toBe("AWS4-HMAC-SHA256");
    expect(q.get("X-Amz-Credential")).toBe("AKIDEXAMPLE/20261219/auto/s3/aws4_request");
    expect(q.get("X-Amz-Date")).toBe("20261219T100000Z");
    expect(q.get("X-Amz-Expires")).toBe("3600");
    expect(q.get("X-Amz-SignedHeaders")).toBe("content-type;host;x-amz-checksum-sha256");
    expect(q.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
    // Deterministic for the same inputs (download URLs rely on this to be cacheable).
    const again = await presignUrl(R2, {
      method: "PUT",
      key: "u/user 1/b/abc",
      expiresIn: 3600,
      headers: { "Content-Type": "image/jpeg", "x-amz-checksum-sha256": "AAAA" },
      signedAt,
    });
    expect(again).toBe(url.toString());
  });

  test("GET with response overrides signs them as query params", async () => {
    const url = new URL(
      await presignUrl(R2, {
        method: "GET",
        key: "u/x/b/abc",
        expiresIn: 5400,
        query: { "response-content-type": "application/pdf", "response-content-disposition": attachmentDisposition("résumé.pdf") },
      }),
    );
    expect(url.searchParams.get("response-content-type")).toBe("application/pdf");
    expect(url.searchParams.get("response-content-disposition")).toBe(
      `attachment; filename="r_sum_.pdf"; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf`,
    );
    expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe("host");
  });

  test("attachmentDisposition", () => {
    expect(attachmentDisposition(undefined)).toBe("attachment");
    expect(attachmentDisposition("")).toBe("attachment");
    expect(attachmentDisposition('a"b\r\n.txt')).toBe(`attachment; filename="a_b__.txt"; filename*=UTF-8''a_b__.txt`);
    expect(attachmentDisposition("it's (1).txt")).toBe(`attachment; filename="it's (1).txt"; filename*=UTF-8''it%27s%20%281%29.txt`);
  });

  test("hexToBase64 and partLayout", () => {
    expect(hexToBase64("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")).toBe(
      "47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=",
    );
    expect(partLayout(100 * MIB)).toEqual({ partSize: 16 * MIB, partCount: 7 });
    expect(partLayout(64 * MIB)).toEqual({ partSize: 16 * MIB, partCount: 4 });
    const huge = partLayout(200 * 1024 * MIB); // 200 GiB → parts must grow to stay ≤ 10,000
    expect(huge.partCount).toBeLessThanOrEqual(10_000);
    expect(huge.partSize % MIB).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Routes against the Neon "test" branch, with an in-memory R2 binding.
// ---------------------------------------------------------------------------
const DB = process.env.TEST_DATABASE_URL;
// Each query opens its own Pool (as in the Worker), over the network to Neon.
setDefaultTimeout(60_000);

class FakeBucket {
  objects = new Map<string, { size: number; contentType?: string }>();
  async head(key: string) {
    const o = this.objects.get(key);
    return o ? { key, size: o.size } : null;
  }
  async put(key: string, value: Uint8Array, opts?: { httpMetadata?: { contentType?: string } }) {
    this.objects.set(key, { size: value.byteLength, contentType: opts?.httpMetadata?.contentType });
    return { key, size: value.byteLength };
  }
  async delete(key: string) {
    this.objects.delete(key);
  }
}

export function makeEnv(bucket: FakeBucket) {
  const pokes: { user: string; version: number }[] = [];
  const env = {
    ...R2,
    DATABASE_URL: DB!,
    BLOBS: bucket,
    USER_SYNC: {
      idFromName: (name: string) => name,
      get: (id: string) => ({ poke: async (version: number) => void pokes.push({ user: id, version }) }),
    },
  } as unknown as Env;
  return { env, pokes };
}

function app(env: Env) {
  const a = new Hono<AppEnv>();
  a.use("*", async (c, next) => {
    c.set("userId", c.req.header("x-test-user")!);
    await next();
  });
  a.route("/v1/blobs", blobRoutes);
  const waits: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void waits.push(p), passThroughOnException() {}, props: {} };
  return async (user: string, method: string, path: string, body?: unknown) => {
    const res = await a.fetch(
      new Request(`http://api.test${path}`, {
        method,
        headers: { "x-test-user": user, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
      env,
      ctx as unknown as ExecutionContext,
    );
    await Promise.all(waits.splice(0));
    return { status: res.status, body: (await res.json()) as any };
  };
}

function randomHex(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");
}

describe.skipIf(!DB)("blob routes (Neon test branch)", () => {
  const user = `test_${uuidv7()}`;
  const other = `test_${uuidv7()}`;
  const bucket = new FakeBucket();
  const { env, pokes } = makeEnv(bucket);
  const call = app(env);

  async function insertBlob(mime: string, size: number) {
    const sha = randomHex();
    const id = blobIdFor(user, sha);
    await query(env, `insert into blobs (id, user_id, sha256, r2_key, mime, size) values ($1, $2, $3, $4, $5, $6)`, [
      id,
      user,
      sha,
      blobR2Key(user, sha),
      mime,
      size,
    ]);
    return { id, sha, key: blobR2Key(user, sha) };
  }

  afterAll(async () => {
    await query(env, "delete from blobs where user_id = any($1)", [[user, other]]);
    await query(env, "delete from sync_users where user_id = any($1)", [[user, other]]);
  });

  test("validates input and ownership", async () => {
    expect((await call(user, "POST", "/v1/blobs/presign", { blob_id: "nope" })).status).toBe(400);
    const missing = await call(user, "POST", "/v1/blobs/presign", { blob_id: uuidv7() });
    expect(missing).toEqual({ status: 404, body: { error: expect.any(String), code: "blob_not_found" } });
    const b = await insertBlob("image/jpeg", 1234);
    expect((await call(other, "POST", "/v1/blobs/presign", { blob_id: b.id })).body.code).toBe("blob_not_found");
    expect((await call(other, "GET", `/v1/blobs/${b.id}/url`)).status).toBe(404);
    expect((await call(user, "POST", "/v1/blobs/presign", { blob_id: b.id, variant: "big" })).status).toBe(400);
  });

  test("image: presign → upload → complete (uploaded) → thumb → ready → urls", async () => {
    const b = await insertBlob("image/jpeg", 1234);

    const pre = await call(user, "POST", "/v1/blobs/presign", { blob_id: b.id });
    expect(pre.status).toBe(200);
    const up = pre.body as Extract<PresignResponse, { status: "upload" }>;
    expect(up.status).toBe("upload");
    expect(up.headers).toEqual({ "Content-Type": "image/jpeg", "x-amz-checksum-sha256": hexToBase64(b.sha) });
    expect(new URL(up.url).pathname).toBe(`/chatdrive/${b.key}`);
    expect(Date.parse(up.expires_at) - Date.now()).toBeGreaterThan(3500_000);

    const early = await call(user, "POST", `/v1/blobs/${b.id}/complete`, {});
    expect(early).toEqual({ status: 409, body: { error: expect.any(String), code: "not_uploaded" } });
    expect((await call(user, "GET", `/v1/blobs/${b.id}/url`)).body.code).toBe("not_uploaded");

    bucket.objects.set(b.key, { size: 1234 });
    const done = await call(user, "POST", `/v1/blobs/${b.id}/complete`, {});
    expect(done.status).toBe(200);
    const blob = done.body.blob as Blob;
    expect(blob.status).toBe("uploaded"); // image without a thumbnail yet
    expect(blob.size).toBe(1234);
    expect(typeof blob.version).toBe("number");
    expect(pokes.at(-1)).toEqual({ user, version: blob.version });

    // Idempotent: same row, no new version, no poke.
    const n = pokes.length;
    const again = await call(user, "POST", `/v1/blobs/${b.id}/complete`, {});
    expect(again.body.blob.version).toBe(blob.version);
    expect(pokes.length).toBe(n);
    expect((await call(user, "POST", "/v1/blobs/presign", { blob_id: b.id })).body).toEqual({ status: "exists" });

    // Original URL works; thumb doesn't exist yet.
    const url = await call(user, "GET", `/v1/blobs/${b.id}/url`);
    expect(url.status).toBe(200);
    expect(new URL(url.body.url).searchParams.get("response-content-type")).toBe("image/jpeg");
    expect((await call(user, "GET", `/v1/blobs/${b.id}/url?variant=thumb`)).body.code).toBe("no_thumb");

    // Thumbnail.
    expect((await call(user, "POST", "/v1/blobs/presign", { blob_id: b.id, variant: "thumb", mime: "image/gif", size: 10 })).body.code).toBe(
      "invalid_thumb",
    );
    expect(
      (await call(user, "POST", "/v1/blobs/presign", { blob_id: b.id, variant: "thumb", mime: "image/webp", size: 3 * MIB })).body.code,
    ).toBe("invalid_thumb");
    const tpre = await call(user, "POST", "/v1/blobs/presign", { blob_id: b.id, variant: "thumb", mime: "image/webp", size: 5000 });
    expect(tpre.body.status).toBe("upload");
    expect(tpre.body.headers).toEqual({ "Content-Type": "image/webp" });
    expect(new URL(tpre.body.url).pathname).toBe(`/chatdrive/${thumbR2Key(user, b.sha)}`);
    expect((await call(user, "POST", `/v1/blobs/${b.id}/complete`, { variant: "thumb" })).body.code).toBe("not_uploaded");
    bucket.objects.set(thumbR2Key(user, b.sha), { size: 5000 });
    const tdone = await call(user, "POST", `/v1/blobs/${b.id}/complete`, { variant: "thumb" });
    expect(tdone.body.blob.status).toBe("ready");
    expect(tdone.body.blob.thumb_r2_key).toBe(thumbR2Key(user, b.sha));
    expect(tdone.body.blob.version).toBeGreaterThan(blob.version);
    expect(pokes.at(-1)).toEqual({ user, version: tdone.body.blob.version });

    const turl = await call(user, "GET", `/v1/blobs/${b.id}/url?variant=thumb`);
    expect(new URL(turl.body.url).pathname).toBe(`/chatdrive/${thumbR2Key(user, b.sha)}`);
    const dl = await call(user, "GET", `/v1/blobs/${b.id}/url?download=1&filename=${encodeURIComponent("Photo 1.jpg")}`);
    expect(new URL(dl.body.url).searchParams.get("response-content-disposition")).toBe(
      `attachment; filename="Photo 1.jpg"; filename*=UTF-8''Photo%201.jpg`,
    );
    // Download URLs are stable within a window, valid for at least an hour.
    expect((await call(user, "GET", `/v1/blobs/${b.id}/url`)).body.url).toBe(url.body.url);
    expect(Date.parse(url.body.expires_at) - Date.now()).toBeGreaterThan(3590_000);
  });

  test("thumb completed before the original: original goes straight to ready", async () => {
    const b = await insertBlob("video/mp4", 2000);
    bucket.objects.set(thumbR2Key(user, b.sha), { size: 100 });
    const t = await call(user, "POST", `/v1/blobs/${b.id}/complete`, { variant: "thumb" });
    expect(t.body.blob.status).toBe("pending");
    bucket.objects.set(b.key, { size: 2000 });
    const o = await call(user, "POST", `/v1/blobs/${b.id}/complete`, {});
    expect(o.body.blob.status).toBe("ready");
  });

  test("non-media files are ready on complete; wrong size is rejected and removed", async () => {
    const pdf = await insertBlob("application/pdf", 10);
    bucket.objects.set(pdf.key, { size: 10 });
    expect((await call(user, "POST", `/v1/blobs/${pdf.id}/complete`, {})).body.blob.status).toBe("ready");

    const bad = await insertBlob("application/zip", 10);
    bucket.objects.set(bad.key, { size: 11 });
    const r = await call(user, "POST", `/v1/blobs/${bad.id}/complete`, {});
    expect(r).toEqual({ status: 409, body: { error: expect.any(String), code: "size_mismatch" } });
    expect(bucket.objects.has(bad.key)).toBe(false);
  });

  test("dedupe: bytes already in R2 → exists", async () => {
    const b = await insertBlob("audio/mpeg", 777);
    bucket.objects.set(b.key, { size: 777 });
    expect((await call(user, "POST", "/v1/blobs/presign", { blob_id: b.id })).body).toEqual({ status: "exists" });
  });

  test("multipart: create upload, presign every part, complete", async () => {
    const size = 100 * MIB;
    const b = await insertBlob("video/mp4", size);
    const realFetch = globalThis.fetch;
    const s3calls: { method: string; url: URL; body?: string }[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
      s3calls.push({ method: init?.method ?? "GET", url, body: init?.body as string | undefined });
      if (url.searchParams.has("uploads")) {
        return new Response(`<?xml version="1.0"?><InitiateMultipartUploadResult><UploadId>UP123</UploadId></InitiateMultipartUploadResult>`);
      }
      if (url.searchParams.get("uploadId") === "UP123") return new Response(`<CompleteMultipartUploadResult/>`);
      return new Response("", { status: 500 });
    }) as typeof fetch;
    try {
      const pre = await call(user, "POST", "/v1/blobs/presign", { blob_id: b.id });
      expect(pre.body.status).toBe("multipart");
      expect(pre.body.upload_id).toBe("UP123");
      expect(pre.body.part_size).toBe(16 * MIB);
      expect(pre.body.parts.length).toBe(7);
      const p3 = new URL(pre.body.parts[2].url);
      expect(p3.searchParams.get("partNumber")).toBe("3");
      expect(p3.searchParams.get("uploadId")).toBe("UP123");
      expect(s3calls[0]!.method).toBe("POST");
      expect(s3calls[0]!.url.pathname).toBe(`/chatdrive/${b.key}`);

      bucket.objects.set(b.key, { size });
      const parts = pre.body.parts.map((p: { part_number: number }) => ({ part_number: p.part_number, etag: `etag${p.part_number}` }));
      const done = await call(user, "POST", `/v1/blobs/${b.id}/complete`, { multipart: { upload_id: "UP123", parts } });
      expect(done.body.blob.status).toBe("uploaded");
      const completeCall = s3calls.find((c) => c.url.searchParams.get("uploadId") === "UP123")!;
      expect(completeCall.method).toBe("POST");
      expect(completeCall.body).toContain(`<Part><PartNumber>1</PartNumber><ETag>&quot;etag1&quot;</ETag></Part>`);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
