// Blob endpoints of our API (services/api/src/routes/blobs.ts), with the Neon Auth JWT.
import type {
  ApiError,
  BlobUrlResponse,
  BlobVariant,
  CompleteRequest,
  CompleteResponse,
  Id,
  PresignRequest,
  PresignResponse,
} from "@chatdrive/core";

import { API_URL } from "@/lib/config";

export class ApiCallError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
  ) {
    super(message);
    this.name = "ApiCallError";
  }
}

export class OfflineError extends Error {
  constructor(cause: unknown) {
    super(`network error: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = "NetworkError";
  }
}

export type GetToken = () => Promise<string | null>;

async function call<T>(getToken: GetToken, method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  let token = await getToken();
  for (let attempt = 0; ; attempt++) {
    if (!token) throw new ApiCallError(401, "signed_out", "signed out");
    let res: Response;
    try {
      res = await fetch(`${API_URL}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      throw new OfflineError(e);
    }
    if (res.status === 401 && attempt === 0) {
      token = await getToken();
      continue;
    }
    if (!res.ok) {
      let err: Partial<ApiError> = {};
      try {
        err = (await res.json()) as Partial<ApiError>;
      } catch {
        // not JSON
      }
      throw new ApiCallError(res.status, err.code ?? err.error ?? null, `${method} ${path}: ${res.status} ${err.error ?? ""}`.trim());
    }
    return (await res.json()) as T;
  }
}

export function presign(getToken: GetToken, req: PresignRequest): Promise<PresignResponse> {
  return call(getToken, "POST", "/v1/blobs/presign", req);
}

export function complete(getToken: GetToken, blobId: Id, req: CompleteRequest): Promise<CompleteResponse> {
  return call(getToken, "POST", `/v1/blobs/${encodeURIComponent(blobId)}/complete`, req);
}

export function blobUrl(
  getToken: GetToken,
  blobId: Id,
  variant: BlobVariant,
  download?: { filename: string },
): Promise<BlobUrlResponse> {
  const q = new URLSearchParams({ variant });
  if (download) {
    q.set("download", "1");
    q.set("filename", download.filename);
  }
  return call(getToken, "GET", `/v1/blobs/${encodeURIComponent(blobId)}/url?${q.toString()}`);
}
