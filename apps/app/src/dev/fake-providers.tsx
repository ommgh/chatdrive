// Fake providers for UI work: EXPO_PUBLIC_FAKE_BACKEND=1 bunx expo start --web
// On web, add ?signedOut to start signed out, or ?share to simulate a share intent.
import type { Id, ItemKind } from "@chatdrive/core";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Linking, Platform } from "react-native";

import { FakeClient, fakeBlobUris, fakeId, seededUploadingBlob } from "@/dev/fake-client";
import {
  AuthContext,
  ClientContext,
  FilesContext,
  ShareIntentContext,
  type AuthState,
  type FileSource,
  type FilesService,
  type LocalFile,
  type SharedPayload,
  type UploadProgress,
} from "@/lib/context";

function query(name: string): boolean {
  if (Platform.OS !== "web" || typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).has(name);
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function FakeProviders({ children }: { children: ReactNode }) {
  const client = useMemo(() => new FakeClient(), []);

  // -- auth ---------------------------------------------------------------
  const [authStatus, setAuthStatus] = useState<AuthState["status"]>("loading");
  const [authError, setAuthError] = useState<string | null>(null);
  const [user, setUser] = useState<AuthState["user"]>(null);

  useEffect(() => {
    const id = setTimeout(() => {
      if (query("signedOut")) setAuthStatus("signedOut");
      else {
        setUser({ id: "fake-user", email: "you@example.com", name: "You", image: null });
        setAuthStatus("signedIn");
      }
    }, 300);
    return () => clearTimeout(id);
  }, []);

  const auth = useMemo<AuthState>(
    () => ({
      status: authStatus,
      user,
      error: authError,
      async signIn(email, password) {
        setAuthError(null);
        await delay(700);
        if (!email.includes("@") || password.length < 6) {
          setAuthError("Invalid email or password.");
          return;
        }
        setUser({ id: "fake-user", email, name: null, image: null });
        setAuthStatus("signedIn");
      },
      async signUp({ email, password, name }) {
        setAuthError(null);
        await delay(800);
        if (password.length < 8) {
          setAuthError("Password must be at least 8 characters.");
          return;
        }
        setUser({ id: "fake-user", email, name, image: null });
        setAuthStatus("signedIn");
      },
      async signOut() {
        await delay(200);
        setUser(null);
        setAuthStatus("signedOut");
      },
    }),
    [authStatus, authError, user],
  );

  // -- files ----------------------------------------------------------------
  const [uploads, setUploads] = useState<Record<Id, UploadProgress>>({});
  const timers = useRef(new Set<ReturnType<typeof setInterval>>());

  const simulateUpload = useCallback(
    (blobId: Id, opts?: { fail?: boolean; start?: number }) => {
      let p = opts?.start ?? 0;
      setUploads((u) => ({ ...u, [blobId]: { blobId, progress: p, status: p ? "uploading" : "hashing" } }));
      const t = setInterval(() => {
        p += 0.06 + Math.random() * 0.08;
        if (opts?.fail && p > 0.55) {
          clearInterval(t);
          timers.current.delete(t);
          setUploads((u) => ({ ...u, [blobId]: { blobId, progress: p, status: "failed", error: "Network error" } }));
          return;
        }
        if (p >= 1) {
          clearInterval(t);
          timers.current.delete(t);
          setUploads((u) => ({ ...u, [blobId]: { blobId, progress: 1, status: "done" } }));
          client._setBlobStatus(blobId, "ready");
          return;
        }
        setUploads((u) => ({ ...u, [blobId]: { blobId, progress: p, status: "uploading" } }));
      }, 350);
      timers.current.add(t);
    },
    [client],
  );

  useEffect(() => {
    const blob = seededUploadingBlob;
    const seed = blob ? setTimeout(() => simulateUpload(blob, { start: 0.2 }), 0) : null;
    const all = timers.current;
    return () => {
      if (seed) clearTimeout(seed);
      for (const t of all) clearInterval(t);
    };
  }, [simulateUpload]);

  const files = useMemo<FilesService>(
    () => ({
      uploads,
      async pick(source: FileSource): Promise<LocalFile[]> {
        if (source === "documents") {
          const r = await DocumentPicker.getDocumentAsync({ multiple: true });
          if (r.canceled) return [];
          return r.assets.map((a) => ({
            uri: a.uri,
            name: a.name,
            mime: a.mimeType ?? "application/octet-stream",
            size: a.size ?? 0,
            file: a.file,
          }));
        }
        const opts: ImagePicker.ImagePickerOptions = { mediaTypes: ["images", "videos"], allowsMultipleSelection: true, quality: 1 };
        const r = source === "camera" ? await ImagePicker.launchCameraAsync(opts) : await ImagePicker.launchImageLibraryAsync(opts);
        if (r.canceled) return [];
        return r.assets.map((a) => ({
          uri: a.uri,
          name: a.fileName ?? `${a.type === "video" ? "VID" : "IMG"}_${Date.now()}.${a.type === "video" ? "mp4" : "jpg"}`,
          mime: a.mimeType ?? (a.type === "video" ? "video/mp4" : "image/jpeg"),
          size: a.fileSize ?? 0,
          width: a.width,
          height: a.height,
          duration_ms: a.duration ?? null,
          file: a.file,
        }));
      },
      async send(chatId: Id, list: LocalFile[], caption?: string) {
        for (const [i, f] of list.entries()) {
          const kind: Extract<ItemKind, "image" | "video" | "audio" | "file"> = f.mime.startsWith("image/")
            ? "image"
            : f.mime.startsWith("video/")
              ? "video"
              : f.mime.startsWith("audio/")
                ? "audio"
                : "file";
          let { width, height } = f;
          if (kind === "image" && (!width || !height) && Platform.OS === "web") {
            const dims = await imageSize(f.uri);
            width = dims?.width ?? null;
            height = dims?.height ?? null;
          }
          const { blob } = await client.addBlobItem({
            chatId,
            kind,
            sha256: fakeId().replace(/-/g, ""),
            mime: f.mime,
            size: f.size,
            filename: f.name,
            width,
            height,
            duration_ms: f.duration_ms ?? null,
            caption: i === list.length - 1 ? (caption ?? null) : null,
          });
          fakeBlobUris.set(blob.id, { original: f.uri });
          simulateUpload(blob.id, { fail: f.name.toLowerCase().includes("fail") });
        }
      },
      retryUploads() {
        for (const u of Object.values(uploads)) if (u.status === "failed") simulateUpload(u.blobId, { start: u.progress });
      },
      async getUri(blobId: Id, variant: "thumb" | "original") {
        await Promise.resolve();
        const u = fakeBlobUris.get(blobId);
        if (!u) return null;
        return variant === "thumb" ? (u.thumb ?? u.original) : u.original;
      },
      async save(itemId: Id) {
        await openItem(client, itemId);
      },
      async open(itemId: Id) {
        await openItem(client, itemId);
      },
    }),
    [uploads, client, simulateUpload],
  );

  // -- share intent ---------------------------------------------------------
  const [pending, setPending] = useState<SharedPayload | null>(() =>
    query("share") ? { text: "Worth reading later", url: "https://expo.dev/blog", files: [] } : null,
  );
  const share = useMemo(() => ({ pending, clear: () => setPending(null) }), [pending]);

  return (
    <AuthContext.Provider value={auth}>
      <ClientContext.Provider value={authStatus === "signedIn" ? client : null}>
        <FilesContext.Provider value={files}>
          <ShareIntentContext.Provider value={share}>{children}</ShareIntentContext.Provider>
        </FilesContext.Provider>
      </ClientContext.Provider>
    </AuthContext.Provider>
  );
}

async function openItem(client: FakeClient, itemId: Id) {
  const item = await client.getItem(itemId);
  const uri = item?.blob_id ? fakeBlobUris.get(item.blob_id)?.original : null;
  if (!uri) return;
  if (Platform.OS === "web") window.open(uri, "_blank", "noopener");
  else await Linking.openURL(uri);
}

function imageSize(uri: string): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    const img = new window.Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => resolve(null);
    img.src = uri;
  });
}
