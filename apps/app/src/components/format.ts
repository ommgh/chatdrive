import type { Item, ItemKind, LinkMeta } from "@chatdrive/core";

import type { IconName } from "@/components/icon";

const DAY = 24 * 60 * 60 * 1000;

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** "14:05", "Yesterday", "Mon", "12 Mar", "12 Mar 2025" for the chat list. */
export function relativeTime(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const days = Math.round((startOfDay(now) - startOfDay(d)) / DAY);
  if (days <= 0) return clock(d);
  if (days === 1) return "Yesterday";
  if (days < 7) return d.toLocaleDateString(undefined, { weekday: "short" });
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

export function clock(d: Date | string): string {
  const date = typeof d === "string" ? new Date(d) : d;
  return date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

/** Date separator label: "Today", "Yesterday", "Monday", "12 March 2025". */
export function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const days = Math.round((startOfDay(now) - startOfDay(d)) / DAY);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days < 7) return d.toLocaleDateString(undefined, { weekday: "long" });
  return d.toLocaleDateString(undefined, {
    day: "numeric",
    month: "long",
    year: d.getFullYear() === now.getFullYear() ? undefined : "numeric",
  });
}

export function sameDay(a: string, b: string): boolean {
  return startOfDay(new Date(a)) === startOfDay(new Date(b));
}

export function fileSize(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return "";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`;
}

export function duration(ms: number | null | undefined): string {
  if (!ms || ms < 0) return "";
  const s = Math.round(ms / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m % 60).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

export function linkMeta(item: Pick<Item, "meta" | "text">): LinkMeta | null {
  const m = item.meta as Partial<LinkMeta> | null;
  if (m && typeof m.url === "string") return m as LinkMeta;
  return null;
}

/** Original filename of a blob item (stored in items.meta by the engine). */
export function itemFilename(item: Pick<Item, "meta" | "kind">): string {
  const m = item.meta as Record<string, unknown> | null;
  const name = m?.filename ?? m?.name ?? m?.file_name;
  if (typeof name === "string" && name) return name;
  return item.kind === "image" ? "Photo" : item.kind === "video" ? "Video" : item.kind === "audio" ? "Audio" : "File";
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/** One-line preview for the chat list. */
export function itemPreview(item: Pick<Item, "kind" | "text" | "meta">): string {
  const caption = item.text?.trim();
  switch (item.kind) {
    case "text":
      return firstLine(caption ?? "");
    case "link": {
      const m = linkMeta(item);
      return `🔗 ${m?.title || (m ? hostOf(m.url) : firstLine(caption ?? "Link"))}`;
    }
    case "image":
      return caption ? `📷 ${firstLine(caption)}` : "📷 Photo";
    case "video":
      return caption ? `🎬 ${firstLine(caption)}` : "🎬 Video";
    case "audio":
      return `🎵 ${itemFilename(item as Item)}`;
    case "file":
      return `📄 ${itemFilename(item as Item)}`;
  }
}

function firstLine(s: string): string {
  const line = s.split("\n").find((l) => l.trim()) ?? "";
  return line.length > 120 ? line.slice(0, 120) + "…" : line;
}

export function fileIcon(name: string, mime?: string | null): IconName {
  const ext = name.split(".").pop()?.toLowerCase() ?? "";
  if (ext === "pdf" || mime === "application/pdf") return "pdf";
  if (mime?.startsWith("video/")) return "video";
  if (mime?.startsWith("audio/")) return "audio";
  if (mime?.startsWith("image/")) return "photo";
  if (["doc", "docx", "txt", "md", "rtf", "odt", "pages"].includes(ext)) return "doc";
  return "file";
}

export function kindIcon(kind: ItemKind): IconName {
  return ({ text: "doc", link: "link", image: "photo", video: "video", audio: "audio", file: "file" } as const)[kind];
}

/** Extension badge text, e.g. "PDF". */
export function extLabel(name: string): string {
  const ext = name.includes(".") ? name.split(".").pop() : "";
  return (ext ?? "").slice(0, 4).toUpperCase();
}

export const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+[^\s<>"'`.,;:!?)\]}]/gi;

export type TextPart = { text: string; url?: string };

export function linkify(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    const i = m.index ?? 0;
    if (i > last) parts.push({ text: text.slice(last, i) });
    parts.push({ text: m[0], url: m[0] });
    last = i + m[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}

/** Splits an FTS snippet with [[match]] markers. */
export function snippetParts(snippet: string): { text: string; match: boolean }[] {
  const out: { text: string; match: boolean }[] = [];
  const re = /\[\[([\s\S]*?)\]\]/g;
  let last = 0;
  for (const m of snippet.matchAll(re)) {
    const i = m.index ?? 0;
    if (i > last) out.push({ text: snippet.slice(last, i), match: false });
    out.push({ text: m[1] ?? "", match: true });
    last = i + m[0].length;
  }
  if (last < snippet.length) out.push({ text: snippet.slice(last), match: false });
  return out;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** "Pixel 8", or null when the item only carries an opaque client id. */
export function deviceLabel(item: Pick<Item, "device_id" | "meta">): string | null {
  const m = item.meta as Record<string, unknown> | null;
  const fromMeta = m?.device_name;
  if (typeof fromMeta === "string" && fromMeta) return fromMeta;
  if (item.device_id && !UUID_RE.test(item.device_id)) return item.device_id;
  return null;
}
