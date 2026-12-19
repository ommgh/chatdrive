// File handling on iOS/Android (expo-file-system SDK 58 File/Directory API). The web build uses
// platform.web.ts with the same exports.
//
// Layout (app sandbox):
//   documents/blobs/<sha256>.<ext>      originals this device sent (kept: "local file")
//   documents/thumbs/<sha256>.webp      thumbnails this device generated
//   cache/dl/<blobId>/<variant>/<name>  downloads of other devices' blobs (the OS may purge them)
//   cache/parts/                        temporary multipart chunks

import { Directory, File, FileMode, Paths } from "expo-file-system";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as VideoThumbnails from "expo-video-thumbnails";

import type { LocalFile } from "@/lib/context";

import { canThumbnailImage, extForMime, extOf, safeName, type BlobKind } from "./kinds";

const THUMB_WIDTH = 320;

function dir(...parts: (string | Directory)[]): Directory {
  const d = new Directory(...parts);
  if (!d.exists) d.create({ intermediates: true, idempotent: true });
  return d;
}

export interface ThumbResult {
  uri: string;
  mime: string;
  size: number;
  /** Dimensions of the original image/video, when decoding found them. */
  sourceWidth: number | null;
  sourceHeight: number | null;
}

/** sha256 (lowercase hex) of the file's bytes, computed natively. */
export async function hashFile(f: LocalFile, _onProgress?: (p: number) => void): Promise<string> {
  return (await new File(f.uri).digest("SHA-256")).toLowerCase();
}

/** Size in bytes, or the given size if the file can't be read. */
export function fileSize(f: LocalFile): number {
  try {
    const s = new File(f.uri).size;
    return s > 0 ? s : f.size;
  } catch {
    return f.size;
  }
}

/**
 * Keep the bytes in app storage so uploads survive restarts and the picker's cache being
 * cleared. Picker output in our cache dir is moved; anything else is copied.
 */
export async function persistFile(f: LocalFile, sha256: string): Promise<string> {
  const ext = extOf(f.name) || extForMime(f.mime);
  const dest = new File(dir(Paths.document, "blobs"), ext ? `${sha256}.${ext}` : sha256);
  if (dest.exists) return dest.uri;
  const src = new File(f.uri);
  if (f.uri.startsWith(Paths.cache.uri)) await src.move(dest);
  else await src.copy(dest);
  return dest.uri;
}

export async function makeThumbnail(f: LocalFile, kind: BlobKind, sha256: string): Promise<ThumbResult | null> {
  try {
    let source = f.uri;
    let sourceWidth: number | null = f.width ?? null;
    let sourceHeight: number | null = f.height ?? null;
    let poster: string | null = null;
    if (kind === "video") {
      const t = await VideoThumbnails.getThumbnailAsync(f.uri, { time: 1000, quality: 0.8 });
      source = poster = t.uri;
      sourceWidth ??= t.width || null;
      sourceHeight ??= t.height || null;
    } else if (kind !== "image" || !canThumbnailImage(f.mime, true)) {
      return null;
    }
    const original = await ImageManipulator.manipulate(source).renderAsync();
    if (kind === "image") {
      sourceWidth = original.width || sourceWidth;
      sourceHeight = original.height || sourceHeight;
    }
    const ctx = ImageManipulator.manipulate(original);
    if (original.width > THUMB_WIDTH) ctx.resize({ width: THUMB_WIDTH });
    const small = await ctx.renderAsync();
    const saved = await small.saveAsync({ format: SaveFormat.WEBP, compress: 0.7 });
    const dest = new File(dir(Paths.document, "thumbs"), `${sha256}.webp`);
    if (dest.exists) dest.delete();
    await new File(saved.uri).move(dest);
    if (poster) new File(poster).delete();
    return { uri: dest.uri, mime: "image/webp", size: dest.size, sourceWidth, sourceHeight };
  } catch (e) {
    console.warn("thumbnail failed", e);
    return null;
  }
}

/** true if this device still has the file at `uri`. */
export async function localExists(uri: string): Promise<boolean> {
  try {
    return new File(uri).exists;
  } catch {
    return false;
  }
}

/** A URI <Image>/<Video> can show for a local file, or null if it's gone. */
export async function displayUri(uri: string): Promise<string | null> {
  return (await localExists(uri)) ? uri : null;
}

export interface PutResult {
  etag: string | null;
}

/**
 * PUT the file (or the byte range [start, end)) to a presigned URL. Native uploads go through
 * the system's URL session (expo-file-system), with progress.
 */
export async function putFile(
  uri: string,
  url: string,
  headers: Record<string, string>,
  range: { start: number; end: number } | null,
  onProgress: (sent: number, total: number) => void,
): Promise<PutResult> {
  let file = new File(uri);
  let temp: File | null = null;
  if (range) {
    temp = new File(dir(Paths.cache, "parts"), `${Date.now()}-${Math.random().toString(36).slice(2)}.part`);
    temp.create({ overwrite: true });
    const src = file.open(FileMode.ReadOnly);
    const out = temp.open(FileMode.WriteOnly);
    try {
      src.offset = range.start;
      let left = range.end - range.start;
      while (left > 0) {
        const chunk = await src.readBytes(Math.min(left, 4 * 1024 * 1024));
        if (chunk.length === 0) break;
        out.writeBytes(chunk);
        left -= chunk.length;
      }
    } finally {
      src.close();
      out.close();
    }
    file = temp;
  }
  try {
    const res = await file.upload(url, {
      httpMethod: "PUT",
      headers,
      onProgress: (p) => onProgress(p.bytesSent, p.totalBytes),
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`upload failed: HTTP ${res.status} ${res.body.slice(0, 200)}`);
    }
    const etag = Object.entries(res.headers).find(([k]) => k.toLowerCase() === "etag")?.[1] ?? null;
    return { etag };
  } finally {
    if (temp?.exists) temp.delete();
  }
}

function cacheFile(blobId: string, variant: string, name: string): File {
  return new File(dir(Paths.cache, "dl", blobId, variant), safeName(name));
}

/** A previously downloaded copy of another device's blob. */
export async function cachedDownload(blobId: string, variant: string, name: string): Promise<string | null> {
  const f = cacheFile(blobId, variant, name);
  return f.exists && f.size > 0 ? f.uri : null;
}

/** Download a presigned URL into the cache and return the local URI. */
export async function downloadToCache(url: string, blobId: string, variant: string, name: string): Promise<string> {
  const f = cacheFile(blobId, variant, name);
  const partial = new File(f.parentDirectory, `${safeName(name)}.download`);
  if (partial.exists) partial.delete();
  try {
    await File.downloadFileAsync(url, partial, { idempotent: true });
    if (f.exists) f.delete();
    await partial.move(f);
    return f.uri;
  } catch (e) {
    if (partial.exists) partial.delete();
    throw e;
  }
}

/** Open a local file with the system viewer (Quick Look / an Android app). */
export async function previewFile(uri: string): Promise<boolean> {
  try {
    const f = new File(uri);
    if (!(await f.canPreview())) return false;
    await f.preview();
    return true;
  } catch {
    return false;
  }
}

/** Web only (bytes of an OPFS file); native shares files by URI instead. */
export async function localBlob(_uri: string): Promise<Blob | null> {
  return null;
}

/** Size of a file this device stored (0 if missing). */
export async function storedSize(uri: string): Promise<number> {
  try {
    return new File(uri).size;
  } catch {
    return 0;
  }
}

/** Copy a local file to cache/dl/<blobId>/original/<name> so the share sheet shows its real name. */
export async function namedCopy(uri: string, blobId: string, name: string): Promise<string> {
  const dest = cacheFile(blobId, "original", name);
  if (dest.exists && dest.size > 0) return dest.uri;
  await new File(uri).copy(dest);
  return dest.uri;
}
