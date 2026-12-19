// Contract between the UI (src/app, src/components, src/hooks) and the platform layer (src/lib).
// The UI reads everything through these three contexts. src/lib provides the real values
// (Neon Auth, the sync engine over expo-sqlite, uploads to R2); src/dev/fake-providers.tsx
// provides in-memory fakes for UI work (EXPO_PUBLIC_FAKE_BACKEND=1).
// Change this file only together with both sides.

import type { ChatDriveClient, Id } from "@chatdrive/core";
import { createContext, useContext } from "react";

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

export interface AuthUser {
  id: string;
  email: string;
  name: string | null;
  image: string | null;
}

export interface AuthState {
  status: "loading" | "signedOut" | "signedIn";
  user: AuthUser | null;
  /** Last sign-in/up error, human readable. */
  error: string | null;
  signIn(email: string, password: string): Promise<void>;
  signUp(input: { email: string; password: string; name: string }): Promise<void>;
  signOut(): Promise<void>;
}

export const AuthContext = createContext<AuthState | null>(null);

export function useAuth(): AuthState {
  const v = useContext(AuthContext);
  if (!v) throw new Error("useAuth outside AuthContext");
  return v;
}

// ---------------------------------------------------------------------------
// Sync client (only present while signed in)
// ---------------------------------------------------------------------------

export const ClientContext = createContext<ChatDriveClient | null>(null);

export function useClient(): ChatDriveClient {
  const v = useContext(ClientContext);
  if (!v) throw new Error("useClient outside ClientContext (signed out?)");
  return v;
}

// ---------------------------------------------------------------------------
// Files: picking, uploading, viewing and saving blobs
// ---------------------------------------------------------------------------

/** A file chosen by the user (picker, camera, drag-and-drop, paste or share intent). */
export interface LocalFile {
  /** file://, content://, blob: or data: URI the platform can read. */
  uri: string;
  name: string;
  mime: string;
  size: number;
  width?: number | null;
  height?: number | null;
  duration_ms?: number | null;
  /** Web/desktop only: the File object from an <input>, drop or paste. */
  file?: File;
}

export interface UploadProgress {
  blobId: Id;
  /** 0..1 */
  progress: number;
  status: "hashing" | "queued" | "uploading" | "done" | "failed";
  error?: string;
}

export type FileSource = "library" | "camera" | "documents";

export interface FilesService {
  /** Opens the system picker. Resolves to [] if cancelled. "camera" is native only. */
  pick(source: FileSource): Promise<LocalFile[]>;
  /** Hashes each file, adds blob + item rows locally (shows instantly), then uploads in the background. */
  send(chatId: Id, files: LocalFile[], caption?: string): Promise<void>;
  /** Upload progress by blob id, for blobs uploading from this device. */
  uploads: Record<Id, UploadProgress>;
  /** Retry failed uploads. */
  retryUploads(): void;
  /**
   * A URI an <Image>/<Video> or link can show: the local file if this device has it, else a cached
   * download or a presigned R2 URL. null while unavailable (e.g. offline and not cached).
   */
  getUri(blobId: Id, variant: "thumb" | "original"): Promise<string | null>;
  /** Native: share sheet / save to Files. Web: download. Desktop: save dialog to a real file. */
  save(itemId: Id): Promise<void>;
  /** Open with the system viewer (native/desktop) or a new tab (web). */
  open(itemId: Id): Promise<void>;
}

export const FilesContext = createContext<FilesService | null>(null);

export function useFiles(): FilesService {
  const v = useContext(FilesContext);
  if (!v) throw new Error("useFiles outside FilesContext");
  return v;
}

// ---------------------------------------------------------------------------
// Share intent (mobile share sheet into a chat). null on platforms without it.
// ---------------------------------------------------------------------------

export interface SharedPayload {
  text: string | null;
  url: string | null;
  files: LocalFile[];
}

export interface ShareIntentState {
  /** Something was shared into the app and is waiting for a chat to be picked. */
  pending: SharedPayload | null;
  /** Clear after sending (or cancelling). */
  clear(): void;
}

export const ShareIntentContext = createContext<ShareIntentState | null>(null);

export function useShareIntent(): ShareIntentState {
  return useContext(ShareIntentContext) ?? { pending: null, clear: () => {} };
}
