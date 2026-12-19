// Web and Tauri: localStorage. In a plain browser the Neon Auth session itself is an HttpOnly
// cookie, so only the cached user profile lands here; with the desktop bridge the session cookie
// value is stored here too (the webview's storage is private to the app).

function ls(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export async function getSecureItem(key: string): Promise<string | null> {
  return ls()?.getItem(key) ?? null;
}

export async function setSecureItem(key: string, value: string): Promise<void> {
  ls()?.setItem(key, value);
}

export async function deleteSecureItem(key: string): Promise<void> {
  ls()?.removeItem(key);
}
