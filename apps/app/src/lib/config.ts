// Public runtime config from EXPO_PUBLIC_* (apps/app/.env, see .env.example). No secrets here.
import { Platform } from "react-native";

function trimSlash(s: string): string {
  return s.replace(/\/+$/, "");
}

/** Chat Drive API (Hono on Workers). */
export const API_URL = trimSlash(process.env.EXPO_PUBLIC_API_URL ?? "http://localhost:8787");

/** Neon Auth (managed Better Auth) base URL, including its /neondb/auth path. */
export const NEON_AUTH_URL = trimSlash(
  process.env.EXPO_PUBLIC_NEON_AUTH_URL ??
    "https://ep-hidden-flower-bi0byz60.neonauth.c-5.ap-southeast-1.aws.neon.tech/neondb/auth",
);

/**
 * Origin sent to Neon Auth by clients that are not a browser (iOS/Android, and the desktop
 * bridge). Better Auth checks it on POSTs (sign-up, sign-out); it must be http(s) and trusted.
 * Custom schemes (chatdrive://, tauri://) cannot be added as trusted domains.
 */
export const AUTH_ORIGIN = trimSlash(process.env.EXPO_PUBLIC_AUTH_ORIGIN ?? "http://localhost");

export const IS_WEB = Platform.OS === "web";
