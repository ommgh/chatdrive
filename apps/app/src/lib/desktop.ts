// Tiny bridge to the Tauri shell (apps/desktop), used only when the web build runs inside it.
// The desktop workstream owns the Rust commands (apps/desktop/src-tauri/src/files.rs) and
// src/platform/desktop; this file talks to the same commands through Tauri's IPC global so the
// app still bundles when that module is absent, and every call degrades to null/false off-desktop.

export type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

function tauriInvoke(): Invoke | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    __TAURI_INTERNALS__?: { invoke?: Invoke };
    __TAURI__?: { core?: { invoke?: Invoke } };
  };
  return w.__TAURI__?.core?.invoke ?? w.__TAURI_INTERNALS__?.invoke ?? null;
}

/** The shell's IPC `invoke`, or null outside the desktop app. */
export function desktopInvoke(): Invoke | null {
  return tauriInvoke();
}

/** true inside the Tauri desktop shell. */
export function isDesktop(): boolean {
  return tauriInvoke() !== null;
}

function isMissingCommand(e: unknown): boolean {
  const msg = String((e as { message?: string })?.message ?? e);
  return /not found|unknown command|not allowed|denied/i.test(msg);
}

/** Native save dialog, then download `url` to the chosen path. Returns the path, null if cancelled. */
export async function desktopSaveUrl(url: string, suggestedName: string): Promise<string | null> {
  const invoke = tauriInvoke();
  if (!invoke) throw new Error("not running in the desktop app");
  return invoke<string | null>("save_url_to_file", { url, suggestedName });
}

/** Download `url` into the app cache and open it with the default application. */
export async function desktopOpenUrl(url: string, name: string): Promise<string> {
  const invoke = tauriInvoke();
  if (!invoke) throw new Error("not running in the desktop app");
  return invoke<string>("open_url_with_system", { url, name });
}

export interface BridgeResponse {
  status: number;
  /** Lower-case header names. Multiple Set-Cookie values joined with "\n". */
  headers: Record<string, string>;
  body: string;
}

let authFetchMissing = false;

/**
 * HTTP request made from Rust (no browser Origin, no cookie jar), used for Neon Auth inside the
 * desktop shell: Neon Auth rejects the tauri://localhost origin and WebKit may drop third-party
 * cookies. Returns null when the shell has no such command (then the caller uses browser fetch).
 */
export async function desktopAuthFetch(
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string },
): Promise<BridgeResponse | null> {
  const invoke = tauriInvoke();
  if (!invoke || authFetchMissing) return null;
  try {
    const res = await invoke<{ status: number; headers: Record<string, string | string[]>; body: string }>(
      "auth_fetch",
      { url, method: init.method, headers: init.headers, body: init.body ?? null },
    );
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(res.headers ?? {})) {
      headers[k.toLowerCase()] = Array.isArray(v) ? v.join("\n") : v;
    }
    return { status: res.status, headers, body: res.body ?? "" };
  } catch (e) {
    if (isMissingCommand(e)) {
      authFetchMissing = true;
      return null;
    }
    throw e;
  }
}
