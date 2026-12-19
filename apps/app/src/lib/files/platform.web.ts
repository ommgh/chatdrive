// File handling in the browser and in Tauri (same web build). Same exports as platform.ts.
//
// Local files are kept in the Origin Private File System (OPFS) under blobs/<sha256> and
// thumbs/<sha256>.webp, so uploads resume after a reload and this device keeps showing its own
// files. URIs: "opfs:blobs/<name>". If OPFS writes aren't available, the File stays in memory
// ("mem:<sha256>") for this session only.

import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

import type { LocalFile } from "@/lib/context";

import { canThumbnailImage, type BlobKind } from "./kinds";

const THUMB_WIDTH = 320;
const SUBTLE_MAX = 256 * 1024 * 1024;
const CHUNK = 8 * 1024 * 1024;

const memory = new Map<string, Blob>();
const objectUrls = new Map<string, string>();

export interface ThumbResult {
  uri: string;
  mime: string;
  size: number;
  sourceWidth: number | null;
  sourceHeight: number | null;
}

async function blobOf(f: LocalFile): Promise<Blob> {
  if (f.file) return f.file;
  const local = await readLocal(f.uri);
  if (local) return local;
  const res = await fetch(f.uri);
  return res.blob();
}

export async function hashFile(f: LocalFile, onProgress?: (p: number) => void): Promise<string> {
  const blob = await blobOf(f);
  const subtle = globalThis.crypto?.subtle;
  if (subtle && blob.size <= SUBTLE_MAX) {
    const digest = await subtle.digest("SHA-256", await blob.arrayBuffer());
    onProgress?.(1);
    return bytesToHex(new Uint8Array(digest));
  }
  const h = sha256.create();
  for (let off = 0; off < blob.size; off += CHUNK) {
    const part = new Uint8Array(await blob.slice(off, off + CHUNK).arrayBuffer());
    h.update(part);
    onProgress?.(Math.min(1, (off + part.length) / blob.size));
    // Let the UI breathe between chunks.
    await new Promise((r) => setTimeout(r, 0));
  }
  return bytesToHex(h.digest());
}

export function fileSize(f: LocalFile): number {
  return f.file?.size ?? f.size;
}

async function opfsDir(name: string): Promise<FileSystemDirectoryHandle | null> {
  try {
    const root = await navigator.storage?.getDirectory?.();
    if (!root) return null;
    return await root.getDirectoryHandle(name, { create: true });
  } catch {
    return null;
  }
}

async function writeOpfs(dirName: string, name: string, data: Blob): Promise<boolean> {
  const d = await opfsDir(dirName);
  if (!d) return false;
  try {
    const fh = await d.getFileHandle(name, { create: true });
    const existing = await fh.getFile();
    if (existing.size === data.size && data.size > 0) return true;
    const createWritable = (fh as FileSystemFileHandle & { createWritable?: () => Promise<FileSystemWritableFileStream> })
      .createWritable;
    if (typeof createWritable !== "function") {
      await d.removeEntry(name).catch(() => {});
      return false;
    }
    const w = await createWritable.call(fh);
    await w.write(data);
    await w.close();
    return true;
  } catch {
    await d.removeEntry(name).catch(() => {});
    return false;
  }
}

async function readLocal(uri: string): Promise<Blob | null> {
  if (uri.startsWith("mem:")) return memory.get(uri) ?? null;
  if (uri.startsWith("opfs:")) {
    const [dirName, name] = uri.slice(5).split("/");
    const d = await opfsDir(dirName!);
    if (!d) return null;
    try {
      return await (await d.getFileHandle(name!)).getFile();
    } catch {
      return null;
    }
  }
  return null;
}

async function persist(dirName: string, name: string, data: Blob): Promise<string> {
  if (await writeOpfs(dirName, name, data)) return `opfs:${dirName}/${name}`;
  const uri = `mem:${dirName}/${name}`;
  memory.set(uri, data);
  return uri;
}

export async function persistFile(f: LocalFile, sha: string): Promise<string> {
  return persist("blobs", sha, await blobOf(f));
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("cannot decode image"));
    img.src = src;
  });
}

function canvasBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

export async function makeThumbnail(f: LocalFile, kind: BlobKind, sha: string): Promise<ThumbResult | null> {
  // Video posters need a decoder per codec; skipped on web (the server can make them later).
  if (kind !== "image" || !canThumbnailImage(f.mime, false)) return null;
  const blob = await blobOf(f);
  const src = URL.createObjectURL(blob);
  try {
    const img = await loadImage(src);
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (!w || !h) return null;
    const scale = Math.min(1, THUMB_WIDTH / w);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    // WebKit can't encode webp and silently returns png: use jpeg there.
    let out = await canvasBlob(canvas, "image/webp", 0.7);
    if (!out || out.type !== "image/webp") out = await canvasBlob(canvas, "image/jpeg", 0.75);
    if (!out) return null;
    const uri = await persist("thumbs", `${sha}.${out.type === "image/webp" ? "webp" : "jpg"}`, out);
    return { uri, mime: out.type, size: out.size, sourceWidth: w, sourceHeight: h };
  } catch (e) {
    console.warn("thumbnail failed", e);
    return null;
  } finally {
    URL.revokeObjectURL(src);
  }
}

export async function localExists(uri: string): Promise<boolean> {
  return (await readLocal(uri)) !== null;
}

export async function displayUri(uri: string): Promise<string | null> {
  const cached = objectUrls.get(uri);
  if (cached) return cached;
  const blob = await readLocal(uri);
  if (!blob) return null;
  const url = URL.createObjectURL(blob);
  objectUrls.set(uri, url);
  return url;
}

export interface PutResult {
  etag: string | null;
}

export async function putFile(
  uri: string,
  url: string,
  headers: Record<string, string>,
  range: { start: number; end: number } | null,
  onProgress: (sent: number, total: number) => void,
): Promise<PutResult> {
  const blob = await readLocal(uri);
  if (!blob) throw new Error("local file is gone (reloaded before it was saved)");
  const body = range ? blob.slice(range.start, range.end) : blob;
  return new Promise<PutResult>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    for (const [k, v] of Object.entries(headers)) {
      // The browser sets these itself and refuses them from scripts.
      if (!/^(content-length|host)$/i.test(k)) xhr.setRequestHeader(k, v);
    }
    xhr.upload.onprogress = (e) => onProgress(e.loaded, e.lengthComputable ? e.total : body.size);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve({ etag: xhr.getResponseHeader("ETag") });
      else reject(new Error(`upload failed: HTTP ${xhr.status} ${xhr.responseText.slice(0, 200)}`));
    };
    xhr.onerror = () => reject(new Error("network error during upload"));
    xhr.ontimeout = () => reject(new Error("upload timed out"));
    xhr.send(body);
  });
}

// Web never downloads into a cache: it shows presigned URLs (the HTTP cache keeps the bytes).
export async function cachedDownload(_blobId: string, _variant: string, _name: string): Promise<string | null> {
  return null;
}

export async function downloadToCache(url: string, _blobId: string, _variant: string, _name: string): Promise<string> {
  return url;
}

export async function previewFile(_uri: string): Promise<boolean> {
  return false;
}

/** The bytes of a local file, for "save" of a blob that isn't uploaded yet. */
export async function localBlob(uri: string): Promise<Blob | null> {
  return readLocal(uri);
}

export async function storedSize(uri: string): Promise<number> {
  return (await readLocal(uri))?.size ?? 0;
}

export async function namedCopy(uri: string, _blobId: string, _name: string): Promise<string> {
  return uri;
}
