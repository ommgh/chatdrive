// JSON POST to the API with the Neon Auth bearer token. On 401 it asks getToken() once more
// (the app refreshes it) and retries once.

import type { ApiError } from "../index";
import type { ApiOptions } from "./types";

/** The request never got a response (offline, DNS, connection reset, truncated body). */
export class NetworkError extends Error {
  constructor(cause: unknown) {
    super(`network error: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = "NetworkError";
  }
}

/** getToken() returned null. */
export class SignedOutError extends Error {
  constructor() {
    super("signed out");
    this.name = "SignedOutError";
  }
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    message: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export function fetchOf(api: ApiOptions): typeof fetch {
  // Wrap so browsers don't throw "Illegal invocation" for an unbound fetch.
  return api.fetch ?? (((input: RequestInfo | URL, init?: RequestInit) => globalThis.fetch(input, init)) as typeof fetch);
}

export async function postJson<T>(api: ApiOptions, path: string, body: unknown): Promise<T> {
  const doFetch = fetchOf(api);
  let token = await api.getToken();
  if (!token) throw new SignedOutError();
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await doFetch(`${api.baseUrl}${path}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch (e) {
      throw new NetworkError(e);
    }
    if (res.status === 401 && attempt === 0) {
      token = await api.getToken();
      if (!token) throw new SignedOutError();
      continue;
    }
    if (!res.ok) {
      let err: Partial<ApiError> | null = null;
      try {
        err = (await res.json()) as Partial<ApiError>;
      } catch {
        // not JSON
      }
      throw new HttpError(res.status, err?.code ?? err?.error, `${path} failed: ${res.status} ${err?.error ?? ""}`.trim());
    }
    try {
      return (await res.json()) as T;
    } catch (e) {
      throw new NetworkError(e);
    }
  }
}
