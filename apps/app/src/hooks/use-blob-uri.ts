import type { Id } from "@chatdrive/core";
import { useEffect, useState } from "react";

import { useClient, useFiles, type FilesService, type UploadProgress } from "@/lib/context";

// URIs can be presigned R2 URLs that expire, so cache them for a while only.
const TTL_MS = 20 * 60 * 1000;
type Entry = { uri: string | null; at: number; pending?: Promise<string | null> };
const caches = new WeakMap<FilesService, Map<string, Entry>>();

function cacheFor(files: FilesService): Map<string, Entry> {
  let m = caches.get(files);
  if (!m) {
    m = new Map();
    caches.set(files, m);
  }
  return m;
}

function peek(files: FilesService, key: string): string | null {
  const e = cacheFor(files).get(key);
  return e && e.uri && Date.now() - e.at < TTL_MS ? e.uri : null;
}

function resolve(files: FilesService, blobId: Id, variant: "thumb" | "original"): Promise<string | null> {
  const key = `${blobId}:${variant}`;
  const cache = cacheFor(files);
  const e = cache.get(key);
  if (e?.uri && Date.now() - e.at < TTL_MS) return Promise.resolve(e.uri);
  if (e?.pending) return e.pending;
  const pending = files
    .getUri(blobId, variant)
    .catch(() => null)
    .then((uri) => {
      // Never cache null: the blob may become available (upload finished, back online).
      if (uri) cache.set(key, { uri, at: Date.now() });
      else cache.delete(key);
      return uri;
    });
  cache.set(key, { uri: null, at: 0, pending });
  return pending;
}

/**
 * A displayable URI for a blob, or null while unavailable. "thumb" falls back to "original".
 * Retries when blobs change (e.g. an upload from another device finished).
 */
export function useBlobUri(blobId: Id | null | undefined, variant: "thumb" | "original"): string | null {
  const files = useFiles();
  const client = useClient();
  const [uri, setUri] = useState<string | null>(() =>
    blobId ? (peek(files, `${blobId}:${variant}`) ?? (variant === "thumb" ? peek(files, `${blobId}:original`) : null)) : null,
  );
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!blobId) return; // the hook returns null for no blob (below)
    let alive = true;
    (async () => {
      let u = await resolve(files, blobId, variant);
      if (!u && variant === "thumb") u = await resolve(files, blobId, "original");
      if (alive) setUri(u);
    })();
    return () => {
      alive = false;
    };
  }, [files, blobId, variant, attempt]);

  useEffect(() => {
    if (!blobId || uri) return;
    return client.onChange((tables) => {
      if (tables.includes("blobs")) setAttempt((a) => a + 1);
    });
  }, [client, blobId, uri]);

  return blobId ? uri : null;
}

/** Upload progress for a blob sent from this device, if any. */
export function useUpload(blobId: Id | null | undefined): UploadProgress | null {
  const files = useFiles();
  return blobId ? (files.uploads[blobId] ?? null) : null;
}
