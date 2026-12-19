import type { NewBlobInput } from "@chatdrive/core";

export type BlobKind = NewBlobInput["kind"];

const EXT_MIME: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  heif: "image/heif",
  avif: "image/avif",
  svg: "image/svg+xml",
  mp4: "video/mp4",
  mov: "video/quicktime",
  m4v: "video/x-m4v",
  webm: "video/webm",
  mkv: "video/x-matroska",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  wav: "audio/wav",
  ogg: "audio/ogg",
  opus: "audio/opus",
  flac: "audio/flac",
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  json: "application/json",
  zip: "application/zip",
};

const MIME_EXT: Record<string, string> = Object.fromEntries(
  Object.entries(EXT_MIME)
    .reverse()
    .map(([ext, mime]) => [mime, ext]),
);

export function extOf(name: string): string {
  const m = /\.([a-z0-9]{1,8})$/i.exec(name);
  return m ? m[1]!.toLowerCase() : "";
}

/** Best mime for a file: the given one unless empty/generic, else from the extension. */
export function mimeFor(name: string, mime: string | null | undefined): string {
  if (mime && mime !== "application/octet-stream") return mime;
  return EXT_MIME[extOf(name)] ?? mime ?? "application/octet-stream";
}

export function extForMime(mime: string): string {
  return MIME_EXT[mime] ?? "";
}

export function kindFor(mime: string): BlobKind {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  return "file";
}

/** Images we can decode to make a thumbnail (not svg; heic only natively). */
export function canThumbnailImage(mime: string, native: boolean): boolean {
  if (!mime.startsWith("image/") || mime === "image/svg+xml") return false;
  if (!native && (mime === "image/heic" || mime === "image/heif")) return false;
  return true;
}

/** A name safe for a file path segment. */
export function safeName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const cleaned = base.replace(/[\u0000-\u001f<>:"|?*]/g, "_").trim();
  return cleaned && cleaned !== "." && cleaned !== ".." ? cleaned.slice(0, 180) : "file";
}
