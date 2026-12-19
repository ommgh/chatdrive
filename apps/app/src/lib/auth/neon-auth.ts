// Neon Auth (managed Better Auth) over its plain HTTP API. Verified against the real server:
//
// - POST /sign-up/email {email,password,name}, POST /sign-in/email {email,password} → {token,user}
//   plus Set-Cookie `__Secure-neon-auth.session_token=<signed token>` (7 days, sliding).
// - The session is ONLY accepted as that cookie (no bearer plugin): `Authorization: Bearer` with
//   the session token returns null/401.
// - GET /get-session → {session,user} | null.  GET /token → {token: <EdDSA JWT, 15 min>} for our
//   API (sub = user id; verified against the JWKS).  POST /sign-out clears the cookie.
// - POSTs that carry a cookie or need a callback (sign-up, sign-out) require an Origin header on
//   the trusted list (localhost is allowed while "allow localhost" is on). Only http(s) origins
//   can be trusted, so chatdrive:// and tauri://localhost can't.
//
// Transports:
// - native (iOS/Android): fetch with credentials "omit", our own Origin, the session cookie read
//   from Set-Cookie and sent back as a Cookie header; stored in SecureStore. (RN exposes
//   Set-Cookie to JS, unlike browsers; this is what @better-auth/expo does too.)
// - desktop (Tauri) with the shell's `auth_fetch` command: same as native, from Rust.
// - browser: credentials "include"; the browser keeps the (HttpOnly, SameSite=None, Partitioned)
//   cookie. We never see the session token, only the user and JWTs.
//
// The @neon/auth SDK isn't used: it targets browsers/Next.js (cookie jar), not React Native.

import { Platform } from "react-native";

import type { AuthUser } from "@/lib/context";
import { AUTH_ORIGIN } from "@/lib/config";
import { desktopAuthFetch, isDesktop } from "@/lib/desktop";
import { deleteSecureItem, getSecureItem, setSecureItem } from "@/lib/secure-storage";

const SESSION_KEY = "chatdrive.auth.session";
const USER_KEY = "chatdrive.auth.user";
const COOKIE_RE = /((?:__Secure-)?neon-auth\.session_token)=([^;,\s]*)/;

export class AuthError extends Error {
  constructor(
    message: string,
    readonly code: string | null,
    readonly status: number,
  ) {
    super(message);
    this.name = "AuthError";
  }
}

export class AuthNetworkError extends Error {
  constructor(cause: unknown) {
    super(`network error: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = "NetworkError";
  }
}

interface StoredCookie {
  name: string;
  value: string;
}

interface RawResponse {
  status: number;
  data: unknown;
  setCookie: string | null;
}

type Mode = "native" | "desktop" | "browser";

const MESSAGES: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: "Wrong email or password.",
  INVALID_EMAIL: "That email address doesn't look right.",
  USER_ALREADY_EXISTS: "An account with this email already exists. Sign in instead.",
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL: "An account with this email already exists. Sign in instead.",
  PASSWORD_TOO_SHORT: "The password is too short (at least 8 characters).",
  PASSWORD_TOO_LONG: "The password is too long.",
  EMAIL_NOT_VERIFIED: "Verify your email first: check your inbox.",
  INVALID_ORIGIN: "This app isn't allowed to sign in from here (untrusted origin).",
  MISSING_ORIGIN: "This app isn't allowed to sign in from here (missing origin).",
  TOO_MANY_REQUESTS: "Too many attempts. Wait a minute and try again.",
};

export function authErrorMessage(e: unknown): string {
  if (e instanceof AuthError) return e.message;
  if (e instanceof AuthNetworkError) return "Can't reach the sign-in server. Check your connection.";
  return e instanceof Error ? e.message : String(e);
}

function toUser(u: unknown): AuthUser | null {
  if (!u || typeof u !== "object") return null;
  const o = u as Record<string, unknown>;
  if (typeof o.id !== "string" || !o.id) return null;
  return {
    id: o.id,
    email: typeof o.email === "string" ? o.email : "",
    name: typeof o.name === "string" && o.name ? o.name : null,
    image: typeof o.image === "string" && o.image ? o.image : null,
  };
}

function b64urlDecode(s: string): string {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  if (typeof atob === "function") return atob(padded);
  // Minimal fallback (ASCII payloads only, which JWT claims we read are).
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  let buf = 0;
  let bits = 0;
  for (const c of padded.replace(/=+$/, "")) {
    buf = (buf << 6) | chars.indexOf(c);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += String.fromCharCode((buf >> bits) & 0xff);
    }
  }
  return out;
}

/** exp (unix seconds) of a JWT, or 0 if unreadable. */
export function jwtExp(token: string): number {
  try {
    const payload = JSON.parse(b64urlDecode(token.split(".")[1] ?? "")) as { exp?: number };
    return typeof payload.exp === "number" ? payload.exp : 0;
  } catch {
    return 0;
  }
}

export class NeonAuthClient {
  private mode: Mode;
  private cookie: StoredCookie | null = null;
  private user: AuthUser | null = null;
  private jwt: { token: string; exp: number } | null = null;
  private tokenInflight: Promise<string | null> | null = null;
  private invalidListeners = new Set<() => void>();

  constructor(private readonly baseUrl: string) {
    this.mode = Platform.OS !== "web" ? "native" : isDesktop() ? "desktop" : "browser";
  }

  /** Loads the stored session and cached user (works offline). */
  async init(): Promise<AuthUser | null> {
    const [c, u] = await Promise.all([getSecureItem(SESSION_KEY), getSecureItem(USER_KEY)]);
    try {
      this.cookie = c ? (JSON.parse(c) as StoredCookie) : null;
    } catch {
      this.cookie = null;
    }
    try {
      this.user = u ? toUser(JSON.parse(u)) : null;
    } catch {
      this.user = null;
    }
    // Native/desktop need the cookie; the browser keeps its own.
    if (this.usesCookieJar() && !this.cookie) this.user = null;
    return this.user;
  }

  get currentUser(): AuthUser | null {
    return this.user;
  }

  /** Called when the server says the session is gone (expired, revoked). */
  onSessionInvalid(fn: () => void): () => void {
    this.invalidListeners.add(fn);
    return () => this.invalidListeners.delete(fn);
  }

  async signIn(email: string, password: string): Promise<AuthUser> {
    const res = await this.request("POST", "/sign-in/email", { email, password });
    return this.finishSignIn(res);
  }

  async signUp(input: { email: string; password: string; name: string }): Promise<AuthUser> {
    const res = await this.request("POST", "/sign-up/email", input);
    return this.finishSignIn(res);
  }

  async signOut(): Promise<void> {
    try {
      if (this.user) await this.request("POST", "/sign-out", {});
    } catch {
      // Offline or already signed out: forget the session locally anyway.
    }
    await this.clear();
  }

  /**
   * Checks the session with the server. Returns the user, null if the session is gone, or
   * undefined if the server couldn't be reached (keep the cached session: offline-first).
   */
  async refreshSession(): Promise<AuthUser | null | undefined> {
    if (this.usesCookieJar() && !this.cookie) return null;
    let res: RawResponse;
    try {
      res = await this.request("GET", "/get-session");
    } catch (e) {
      if (e instanceof AuthError && e.status === 401) return this.invalidate();
      return undefined;
    }
    const user = toUser((res.data as { user?: unknown } | null)?.user);
    if (!user) return this.invalidate();
    this.user = user;
    await setSecureItem(USER_KEY, JSON.stringify(user));
    return user;
  }

  /**
   * A valid JWT for our API, cached until ~60 s before it expires. null when signed out.
   * Throws AuthNetworkError when offline and no unexpired token is cached.
   */
  async getToken(): Promise<string | null> {
    if (!this.user) return null;
    const now = Date.now() / 1000;
    if (this.jwt && this.jwt.exp - 60 > now) return this.jwt.token;
    this.tokenInflight ??= this.fetchToken().finally(() => {
      this.tokenInflight = null;
    });
    return this.tokenInflight;
  }

  private async fetchToken(): Promise<string | null> {
    try {
      const res = await this.request("GET", "/token");
      const token = (res.data as { token?: unknown } | null)?.token;
      if (typeof token !== "string" || !token) return null;
      this.jwt = { token, exp: jwtExp(token) || Date.now() / 1000 + 600 };
      return token;
    } catch (e) {
      if (e instanceof AuthError && e.status === 401) {
        await this.invalidate();
        return null;
      }
      // Offline: an older token that hasn't expired yet is still accepted by the API.
      if (this.jwt && this.jwt.exp > Date.now() / 1000 + 5) return this.jwt.token;
      throw e;
    }
  }

  private usesCookieJar(): boolean {
    return this.mode !== "browser";
  }

  private async finishSignIn(res: RawResponse): Promise<AuthUser> {
    const data = res.data as { user?: unknown; token?: unknown } | null;
    const user = toUser(data?.user);
    if (!user) throw new AuthError("Unexpected response from the sign-in server.", null, res.status);
    if (this.usesCookieJar() && !this.cookie) {
      // No session issued: the branch requires email verification first.
      throw new AuthError(MESSAGES.EMAIL_NOT_VERIFIED!, "EMAIL_NOT_VERIFIED", res.status);
    }
    if (!this.usesCookieJar() && !data?.token) {
      throw new AuthError(MESSAGES.EMAIL_NOT_VERIFIED!, "EMAIL_NOT_VERIFIED", res.status);
    }
    this.user = user;
    this.jwt = null;
    await setSecureItem(USER_KEY, JSON.stringify(user));
    return user;
  }

  private async invalidate(): Promise<null> {
    const had = this.user !== null;
    await this.clear();
    if (had) for (const fn of this.invalidListeners) fn();
    return null;
  }

  private async clear(): Promise<void> {
    this.user = null;
    this.cookie = null;
    this.jwt = null;
    await Promise.all([deleteSecureItem(SESSION_KEY), deleteSecureItem(USER_KEY)]).catch(() => {});
  }

  private async captureCookie(setCookie: string | null): Promise<void> {
    if (!setCookie) return;
    const m = COOKIE_RE.exec(setCookie);
    if (!m) return;
    const [, name, value] = m;
    if (!value) {
      this.cookie = null;
      await deleteSecureItem(SESSION_KEY).catch(() => {});
      return;
    }
    this.cookie = { name: name!, value: value! };
    await setSecureItem(SESSION_KEY, JSON.stringify(this.cookie));
  }

  private async request(method: "GET" | "POST", path: string, body?: unknown): Promise<RawResponse> {
    const url = `${this.baseUrl}${path}`;
    const headers: Record<string, string> = { Accept: "application/json" };
    const payload = body === undefined ? undefined : JSON.stringify(body);
    if (payload !== undefined) headers["Content-Type"] = "application/json";

    let raw: { status: number; text: string; setCookie: string | null };
    if (this.mode === "browser") {
      raw = await this.browserFetch(url, method, headers, payload);
    } else {
      headers.Origin = AUTH_ORIGIN;
      if (this.cookie) headers.Cookie = `${this.cookie.name}=${this.cookie.value}`;
      let bridged = null;
      if (this.mode === "desktop") {
        try {
          bridged = await desktopAuthFetch(url, { method, headers, body: payload });
        } catch (e) {
          throw new AuthNetworkError(e);
        }
        if (!bridged) {
          // The shell has no auth_fetch command: use the browser's cookie jar instead.
          this.mode = "browser";
          delete headers.Origin;
          delete headers.Cookie;
          return this.request(method, path, body);
        }
        raw = { status: bridged.status, text: bridged.body, setCookie: bridged.headers["set-cookie"] ?? null };
      } else {
        let res: Response;
        try {
          res = await fetch(url, { method, headers, body: payload, credentials: "omit" });
        } catch (e) {
          throw new AuthNetworkError(e);
        }
        raw = { status: res.status, text: await res.text().catch(() => ""), setCookie: res.headers.get("set-cookie") };
      }
      await this.captureCookie(raw.setCookie);
    }

    let data: unknown = null;
    try {
      data = raw.text ? JSON.parse(raw.text) : null;
    } catch {
      data = null;
    }
    if (raw.status < 200 || raw.status >= 300) {
      const err = (data ?? {}) as { code?: string; message?: string };
      const code = err.code ?? null;
      const message = (code && MESSAGES[code]) || err.message || `Sign-in server error (${raw.status}).`;
      throw new AuthError(message, code, raw.status);
    }
    return { status: raw.status, data, setCookie: raw.setCookie };
  }

  private async browserFetch(
    url: string,
    method: string,
    headers: Record<string, string>,
    body: string | undefined,
  ): Promise<{ status: number; text: string; setCookie: null }> {
    let res: Response;
    try {
      res = await fetch(url, { method, headers, body, credentials: "include" });
    } catch (e) {
      throw new AuthNetworkError(e);
    }
    return { status: res.status, text: await res.text().catch(() => ""), setCookie: null };
  }
}
