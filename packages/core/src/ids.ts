// Id helpers shared by every device and the API. Pure TS: runs in React Native (Hermes),
// browsers, Tauri's webview, Cloudflare Workers and bun.
//
// - Row ids are UUIDv7 generated on the device (time-ordered, so items sort by creation).
// - Blob ids are UUIDv5 of `${user_id}:${sha256}` in BLOB_ID_NAMESPACE, so two devices adding
//   the same file offline produce the same id, and the server can check it.

import { sha1 } from "@noble/hashes/legacy.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

/** Fixed namespace for blob ids. Never change it: existing blob ids depend on it. */
export const BLOB_ID_NAMESPACE = "6f1c3c1e-6d2a-4c47-9a39-3b0d6c2f8e51";

function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  const c = (globalThis as { crypto?: { getRandomValues?: (a: Uint8Array) => Uint8Array } }).crypto;
  if (!c?.getRandomValues) {
    throw new Error("crypto.getRandomValues is not available; install a polyfill (expo-crypto) at app start");
  }
  c.getRandomValues(out);
  return out;
}

function format(b: Uint8Array): string {
  const h = bytesToHex(b);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

function parse(uuid: string): Uint8Array {
  const hex = uuid.replace(/-/g, "");
  if (!/^[0-9a-f]{32}$/i.test(hex)) throw new Error(`invalid uuid: ${uuid}`);
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

let lastMs = -1;
let lastSeq = 0;

/** UUIDv7 (RFC 9562): 48-bit unix ms timestamp, then random bits. Monotonic within one process. */
export function uuidv7(now: number = Date.now()): string {
  const b = randomBytes(16);
  // Keep ids created in the same millisecond ordered: use a 12-bit counter in rand_a.
  if (now <= lastMs) {
    now = lastMs;
    lastSeq++;
    if (lastSeq > 0xfff) {
      now = ++lastMs;
      lastSeq = 0;
    }
  } else {
    lastMs = now;
    lastSeq = b[6]! & 0x07; // random start, leaves room to count up
  }
  b[0] = (now / 2 ** 40) & 0xff;
  b[1] = (now / 2 ** 32) & 0xff;
  b[2] = (now >>> 24) & 0xff;
  b[3] = (now >>> 16) & 0xff;
  b[4] = (now >>> 8) & 0xff;
  b[5] = now & 0xff;
  b[6] = 0x70 | ((lastSeq >>> 8) & 0x0f);
  b[7] = lastSeq & 0xff;
  b[8] = (b[8]! & 0x3f) | 0x80;
  return format(b);
}

/** UUIDv5 (RFC 9562): SHA-1 of namespace bytes + name bytes. */
export function uuidv5(name: string, namespace: string): string {
  const ns = parse(namespace);
  const nameBytes = utf8ToBytes(name);
  const input = new Uint8Array(ns.length + nameBytes.length);
  input.set(ns);
  input.set(nameBytes, ns.length);
  const b = sha1(input).slice(0, 16);
  b[6] = (b[6]! & 0x0f) | 0x50;
  b[8] = (b[8]! & 0x3f) | 0x80;
  return format(b);
}

/** The blob id for a file: UUIDv5 of `${userId}:${sha256hex}`. Server and clients both compute it. */
export function blobIdFor(userId: string, sha256Hex: string): string {
  return uuidv5(`${userId}:${sha256Hex.toLowerCase()}`, BLOB_ID_NAMESPACE);
}

/** R2 key of a blob's original bytes. */
export function blobR2Key(userId: string, sha256Hex: string): string {
  return `u/${userId}/b/${sha256Hex.toLowerCase()}`;
}

/** R2 key of a blob's thumbnail. */
export function thumbR2Key(userId: string, sha256Hex: string): string {
  return `u/${userId}/t/${sha256Hex.toLowerCase()}.webp`;
}

/** sha256 of bytes as lowercase hex. Pure JS: fine for small inputs; platforms should use native digests for big files. */
export function sha256Hex(data: Uint8Array): string {
  return bytesToHex(sha256(data));
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(s: unknown): s is string {
  return typeof s === "string" && UUID_RE.test(s);
}
