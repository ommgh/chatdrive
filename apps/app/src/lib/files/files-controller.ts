// FilesService behind FilesContext: hashing + local rows on send, the persistent upload queue,
// and getUri/save/open. Platform specifics are in ./platform(.web).ts and @/lib/desktop.
//
// Upload order per blob (docs/ARCHITECTURE.md, "Sending a photo, video or file"):
//   syncNow (the server must have the blobs row) → presign → PUT bytes to R2 (multipart when the
//   server says so) → complete → then the same for the thumbnail variant → updateLocalFile.
// The queue is rebuilt from client.listPendingUploads() at start, when the network comes back and
// on retryUploads(), so it survives restarts. Concurrency 2, exponential backoff.

import { blobIdFor, type BlobVariant, type ChatDriveClient, type Id } from "@chatdrive/core";
import * as Sharing from "expo-sharing";
import { Platform } from "react-native";

import type { FilesService, LocalFile, UploadProgress } from "@/lib/context";
import { desktopOpenUrl, desktopSaveUrl, isDesktop } from "@/lib/desktop";

import { ApiCallError, blobUrl, complete, presign, type GetToken } from "./api";
import { extForMime, kindFor, mimeFor, safeName } from "./kinds";
import { pickFiles } from "./pick";
import * as P from "./platform";

const CONCURRENCY = 2;
const MAX_AUTO_ATTEMPTS = 8;
const WEB = Platform.OS === "web";

type Listener = (uploads: Record<Id, UploadProgress>) => void;

class PermanentError extends Error {}

function isNetwork(e: unknown): boolean {
  return e instanceof Error && (e.name === "NetworkError" || /network|offline|timed out|failed to fetch/i.test(e.message));
}

function backoffMs(attempts: number): number {
  return Math.min(2000 * 2 ** Math.max(0, attempts - 1), 5 * 60 * 1000);
}

function thumbMime(uri: string): string {
  return /\.jpe?g$/i.test(uri) ? "image/jpeg" : "image/webp";
}

function triggerBrowserDownload(href: string, filename: string): void {
  const a = document.createElement("a");
  a.href = href;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export class FilesController {
  uploads: Record<Id, UploadProgress> = {};
  private listeners = new Set<Listener>();
  private queue: Id[] = [];
  private active = new Set<Id>();
  private timers = new Map<Id, ReturnType<typeof setTimeout>>();
  private urlCache = new Map<string, { url: string; exp: number }>();
  private downloads = new Map<string, Promise<string | null>>();
  private stopped = false;
  private online = true;

  constructor(
    private readonly client: ChatDriveClient,
    private readonly getToken: GetToken,
  ) {}

  // ---------------------------------------------------------------------------------------------
  // lifecycle and state

  start(): void {
    this.stopped = false;
    void this.resume();
  }

  stop(): void {
    this.stopped = true;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    this.queue = [];
  }

  setOnline(online: boolean): void {
    const was = this.online;
    this.online = online;
    if (online && !was) void this.resume(true);
  }

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private setProgress(blobId: Id, p: Omit<UploadProgress, "blobId"> | null): void {
    const next = { ...this.uploads };
    if (p) next[blobId] = { blobId, ...p };
    else delete next[blobId];
    this.uploads = next;
    for (const fn of this.listeners) fn(next);
  }

  // ---------------------------------------------------------------------------------------------
  // FilesService

  pick = (source: Parameters<FilesService["pick"]>[0]) => pickFiles(source);

  send = async (chatId: Id, files: LocalFile[], caption?: string): Promise<void> => {
    const text = caption?.trim() ? caption.trim() : null;
    for (let i = 0; i < files.length; i++) {
      const f = { ...files[i]!, mime: mimeFor(files[i]!.name, files[i]!.mime) };
      f.size = P.fileSize(f);
      const kind = kindFor(f.mime);
      const sha = await P.hashFile(f);
      const blobId = blobIdFor(this.client.userId, sha);
      this.setProgress(blobId, { progress: 0, status: "hashing" });
      try {
        const uri = await P.persistFile(f, sha);
        const stored: LocalFile = { ...f, uri };
        const thumb = await P.makeThumbnail(stored, kind, sha);
        const { blob, blobIsNew } = await this.client.addBlobItem({
          chatId,
          kind,
          sha256: sha,
          mime: f.mime,
          size: f.size || (await P.storedSize(uri)),
          filename: f.name,
          width: f.width ?? thumb?.sourceWidth ?? null,
          height: f.height ?? thumb?.sourceHeight ?? null,
          duration_ms: f.duration_ms ?? null,
          caption: i === 0 ? text : null,
        });
        const existing = await this.client.getLocalFile(blob.id);
        const needsUpload = blobIsNew || blob.status === "pending" || blob.status === "failed";
        if (!existing || (!(await P.localExists(existing.uri)) && needsUpload)) {
          await this.client.setLocalFile(blob.id, { uri, thumbUri: thumb?.uri ?? null, needsUpload });
        }
        const record = await this.client.getLocalFile(blob.id);
        if (record && (!record.original_uploaded || !record.thumb_uploaded)) {
          this.setProgress(blob.id, { progress: 0, status: "queued" });
          this.enqueue(blob.id);
        } else {
          this.setProgress(blob.id, null);
        }
      } catch (e) {
        this.setProgress(blobId, { progress: 0, status: "failed", error: e instanceof Error ? e.message : String(e) });
        throw e;
      }
    }
  };

  retryUploads = (): void => {
    void this.resume(true);
  };

  getUri = async (blobId: Id, variant: BlobVariant): Promise<string | null> => {
    const local = await this.client.getLocalFile(blobId);
    const blob = await this.client.getBlob(blobId);
    if (local) {
      if (variant === "thumb" && local.thumb_uri) {
        const u = await P.displayUri(local.thumb_uri);
        if (u) return u;
      }
      if (variant === "original" || blob?.mime.startsWith("image/")) {
        const u = await P.displayUri(local.uri);
        if (u) return u;
      }
    }
    if (!blob) return null;
    if (variant === "thumb" && !blob.thumb_r2_key) return null;
    if (variant === "original" && (blob.status === "pending" || blob.status === "failed")) return null;

    if (WEB) {
      const remote = await this.remoteUrl(blobId, variant).catch(() => null);
      if (!remote) return null;
      // Photos and thumbnails go through fetch (R2 allows it via CORS) into a same-origin blob:
      // URL. A plain <img src=presigned-url> is blocked under `Cross-Origin-Embedder-Policy:
      // require-corp`, which WebKit (desktop shell, Safari) needs for the local database.
      if (variant === "thumb" || blob.mime.startsWith("image/")) return this.objectUrl(`${blobId}:${variant}`, remote).catch(() => remote);
      return remote;
    }

    const name = variant === "thumb" ? "thumb.webp" : `original${extForMime(blob.mime) ? `.${extForMime(blob.mime)}` : ""}`;
    const cached = await P.cachedDownload(blobId, variant, name);
    if (cached) return cached;
    // Big videos stream from R2 instead of downloading first.
    if (variant === "original" && blob.mime.startsWith("video/")) return this.remoteUrl(blobId, variant).catch(() => null);
    return this.download(blobId, variant, name);
  };

  save = async (itemId: Id): Promise<void> => {
    const { blob, local, filename } = await this.itemFile(itemId);
    if (WEB) {
      if (blob.status !== "pending" && blob.status !== "failed") {
        const { url } = await blobUrl(this.getToken, blob.id, "original", { filename });
        if (isDesktop()) {
          await desktopSaveUrl(url, filename);
          return;
        }
        triggerBrowserDownload(url, filename);
        return;
      }
      const bytes = local ? await P.localBlob(local.uri) : null;
      if (!bytes) throw new Error("This file isn't uploaded yet and isn't on this device.");
      const href = URL.createObjectURL(bytes);
      triggerBrowserDownload(href, filename);
      setTimeout(() => URL.revokeObjectURL(href), 60_000);
      return;
    }
    const uri = await this.nativeOriginal(blob.id, blob.mime, blob.status, local?.uri ?? null, filename);
    if (!(await Sharing.isAvailableAsync())) throw new Error("Sharing isn't available on this device.");
    await Sharing.shareAsync(uri, { mimeType: blob.mime, dialogTitle: filename });
  };

  open = async (itemId: Id): Promise<void> => {
    const { blob, local, filename } = await this.itemFile(itemId);
    if (WEB) {
      let href: string | null = null;
      if (blob.status !== "pending" && blob.status !== "failed") {
        href = (await blobUrl(this.getToken, blob.id, "original")).url;
        if (isDesktop()) {
          await desktopOpenUrl(href, filename);
          return;
        }
      } else if (local) {
        href = await P.displayUri(local.uri);
      }
      if (!href) throw new Error("This file isn't uploaded yet and isn't on this device.");
      window.open(href, "_blank", "noopener");
      return;
    }
    const uri = await this.nativeOriginal(blob.id, blob.mime, blob.status, local?.uri ?? null, filename);
    if (await P.previewFile(uri)) return;
    await Sharing.shareAsync(uri, { mimeType: blob.mime, dialogTitle: filename });
  };

  // ---------------------------------------------------------------------------------------------
  // helpers for getUri/save/open

  private async itemFile(itemId: Id) {
    const item = await this.client.getItem(itemId);
    if (!item?.blob_id) throw new Error("This message has no file.");
    const blob = await this.client.getBlob(item.blob_id);
    if (!blob) throw new Error("The file hasn't synced to this device yet.");
    const local = await this.client.getLocalFile(blob.id);
    const metaName = typeof item.meta?.filename === "string" ? item.meta.filename : null;
    const ext = extForMime(blob.mime);
    const filename = safeName(metaName ?? `chatdrive-${blob.sha256.slice(0, 8)}${ext ? `.${ext}` : ""}`);
    return { item, blob, local, filename };
  }

  /** A local file:// URI of the original with its real name (copied or downloaded). */
  private async nativeOriginal(blobId: Id, mime: string, status: string, localUri: string | null, filename: string): Promise<string> {
    if (localUri && (await P.localExists(localUri))) return P.namedCopy(localUri, blobId, filename);
    if (status === "pending" || status === "failed") throw new Error("This file isn't uploaded yet and isn't on this device.");
    const cached = await P.cachedDownload(blobId, "original", filename);
    if (cached) return cached;
    const uri = await this.download(blobId, "original", filename);
    if (!uri) throw new Error(`Couldn't download the file (${mime}). Check your connection.`);
    return uri;
  }

  private objectUrls = new Map<string, Promise<string>>();

  /** Web: fetch a (CORS-enabled) URL once and keep it as a blob: URL for this session. */
  private objectUrl(key: string, url: string): Promise<string> {
    let p = this.objectUrls.get(key);
    if (!p) {
      p = (async () => {
        const res = await fetch(url, { mode: "cors" });
        if (!res.ok) throw new Error(`download failed: ${res.status}`);
        return URL.createObjectURL(await res.blob());
      })();
      p.catch(() => this.objectUrls.delete(key));
      this.objectUrls.set(key, p);
    }
    return p;
  }

  private async remoteUrl(blobId: Id, variant: BlobVariant): Promise<string> {
    const key = `${blobId}:${variant}`;
    const hit = this.urlCache.get(key);
    if (hit && hit.exp - 60_000 > Date.now()) return hit.url;
    const res = await blobUrl(this.getToken, blobId, variant);
    const exp = Date.parse(res.expires_at);
    this.urlCache.set(key, { url: res.url, exp: Number.isFinite(exp) ? exp : Date.now() + 5 * 60_000 });
    return res.url;
  }

  private download(blobId: Id, variant: BlobVariant, name: string): Promise<string | null> {
    const key = `${blobId}:${variant}:${name}`;
    let p = this.downloads.get(key);
    if (!p) {
      p = (async () => {
        try {
          const url = await this.remoteUrl(blobId, variant);
          return await P.downloadToCache(url, blobId, variant, name);
        } catch {
          return null;
        } finally {
          this.downloads.delete(key);
        }
      })();
      this.downloads.set(key, p);
    }
    return p;
  }

  // ---------------------------------------------------------------------------------------------
  // upload queue

  private async resume(resetBackoff = false): Promise<void> {
    if (this.stopped) return;
    let pending: Awaited<ReturnType<ChatDriveClient["listPendingUploads"]>>;
    try {
      pending = await this.client.listPendingUploads();
    } catch {
      return;
    }
    for (const { blob, file } of pending) {
      if (resetBackoff) {
        const t = this.timers.get(blob.id);
        if (t) clearTimeout(t);
        this.timers.delete(blob.id);
      }
      if (this.timers.has(blob.id)) continue;
      const failedForGood = file.attempts >= MAX_AUTO_ATTEMPTS && !resetBackoff;
      if (failedForGood) {
        this.setProgress(blob.id, { progress: 0, status: "failed", error: file.last_error ?? "upload failed" });
        continue;
      }
      if (!this.uploads[blob.id] || this.uploads[blob.id]!.status === "failed") {
        this.setProgress(blob.id, { progress: 0, status: "queued" });
      }
      this.enqueue(blob.id);
    }
  }

  private enqueue(blobId: Id): void {
    if (this.stopped || this.active.has(blobId) || this.queue.includes(blobId)) return;
    this.queue.push(blobId);
    this.pump();
  }

  private pump(): void {
    while (!this.stopped && this.active.size < CONCURRENCY && this.queue.length > 0) {
      const blobId = this.queue.shift()!;
      this.active.add(blobId);
      void this.process(blobId).finally(() => {
        this.active.delete(blobId);
        this.pump();
      });
    }
  }

  private async process(blobId: Id): Promise<void> {
    const file = await this.client.getLocalFile(blobId);
    const blob = await this.client.getBlob(blobId);
    if (!file || !blob || (file.original_uploaded && file.thumb_uploaded)) {
      this.setProgress(blobId, null);
      return;
    }
    const hasThumb = !file.thumb_uploaded && !!file.thumb_uri;
    const share = hasThumb ? 0.95 : 1;
    this.setProgress(blobId, { progress: 0, status: "uploading" });
    try {
      // The server must have the blobs row before presign.
      await this.client.syncNow();

      if (!file.original_uploaded) {
        if (!(await P.localExists(file.uri))) throw new PermanentError("The file is no longer on this device.");
        await this.uploadVariant(blobId, "original", file.uri, blob.size, blob.mime, (p) =>
          this.setProgress(blobId, { progress: p * share, status: "uploading" }),
        );
        await this.client.updateLocalFile(blobId, { original_uploaded: true, last_error: null });
      }
      if (hasThumb && file.thumb_uri) {
        if (await P.localExists(file.thumb_uri)) {
          const size = await P.storedSize(file.thumb_uri);
          await this.uploadVariant(blobId, "thumb", file.thumb_uri, size, thumbMime(file.thumb_uri), (p) =>
            this.setProgress(blobId, { progress: share + p * (1 - share), status: "uploading" }),
          );
        }
        await this.client.updateLocalFile(blobId, { thumb_uploaded: true, last_error: null });
      }
      this.setProgress(blobId, { progress: 1, status: "done" });
      setTimeout(() => {
        if (this.uploads[blobId]?.status === "done") this.setProgress(blobId, null);
      }, 4000);
    } catch (e) {
      await this.failed(blobId, file.attempts + 1, e);
    }
  }

  private async uploadVariant(
    blobId: Id,
    variant: BlobVariant,
    uri: string,
    size: number,
    mime: string,
    onProgress: (p: number) => void,
  ): Promise<void> {
    const res = await presign(this.getToken, {
      blob_id: blobId,
      variant,
      ...(variant === "thumb" ? { mime, size } : {}),
    });
    if (res.status === "upload") {
      await P.putFile(uri, res.url, res.headers, null, (sent, total) => onProgress(total ? sent / total : 0));
      await complete(this.getToken, blobId, { variant });
    } else if (res.status === "multipart") {
      const parts: { part_number: number; etag: string }[] = [];
      let done = 0;
      for (const part of res.parts) {
        const start = (part.part_number - 1) * res.part_size;
        const end = Math.min(start + res.part_size, size);
        const { etag } = await P.putFile(uri, part.url, {}, { start, end }, (sent) =>
          onProgress(size ? (done + sent) / size : 0),
        );
        if (!etag) throw new Error("R2 didn't return an ETag for a part (check the bucket's CORS ExposeHeaders).");
        parts.push({ part_number: part.part_number, etag });
        done += end - start;
      }
      await complete(this.getToken, blobId, { variant, multipart: { upload_id: res.upload_id, parts } });
    } else {
      // Already in R2 (same bytes from another device): just make sure the row says so.
      try {
        await complete(this.getToken, blobId, { variant });
      } catch (e) {
        if (!(e instanceof ApiCallError && (e.status === 409 || e.status === 400))) throw e;
      }
    }
    onProgress(1);
  }

  private async failed(blobId: Id, attempts: number, e: unknown): Promise<void> {
    const message = e instanceof Error ? e.message : String(e);
    await this.client.updateLocalFile(blobId, { attempts, last_error: message }).catch(() => {});
    const permanent =
      e instanceof PermanentError ||
      (e instanceof ApiCallError && e.status >= 400 && e.status < 500 && e.status !== 401 && e.status !== 404 && e.status !== 408 && e.status !== 429);
    if (permanent || attempts >= MAX_AUTO_ATTEMPTS) {
      this.setProgress(blobId, { progress: 0, status: "failed", error: message });
      return;
    }
    // 404 blob_not_found: the blobs row hasn't reached the server yet; offline: wait for the
    // network (setOnline resumes early). Otherwise back off.
    const notFound = e instanceof ApiCallError && e.status === 404;
    const delay = notFound ? 5000 : backoffMs(attempts);
    this.setProgress(blobId, { progress: 0, status: "queued", error: isNetwork(e) ? "waiting for network" : message });
    const t = setTimeout(() => {
      this.timers.delete(blobId);
      this.enqueue(blobId);
    }, delay);
    this.timers.set(blobId, t);
  }
}
