// iOS/Android: things shared into the app from the system share sheet (expo-share-intent 9,
// config plugin in app.json). Needs a development build; in Expo Go the native module is absent
// and this stays empty. The web build uses share-intent-provider.web.tsx.
import { useShareIntent as useExpoShareIntent, type ShareIntent } from "expo-share-intent";
import { useMemo, type ReactNode } from "react";

import { ShareIntentContext, type LocalFile, type SharedPayload, type ShareIntentState } from "@/lib/context";
import { mimeFor } from "@/lib/files/kinds";

function toPayload(s: ShareIntent): SharedPayload | null {
  const files: LocalFile[] = (s.files ?? []).map((f) => ({
    uri: f.path.startsWith("/") ? `file://${f.path}` : f.path,
    name: f.fileName || "shared-file",
    mime: mimeFor(f.fileName ?? "", f.mimeType),
    size: f.size ?? 0,
    width: f.width ?? null,
    height: f.height ?? null,
    duration_ms: f.duration ?? null,
  }));
  const url = s.webUrl ?? null;
  let text = s.text?.trim() || null;
  if (text && url && text === url) text = null;
  if (!text && !url && files.length === 0) return null;
  return { text, url, files };
}

export function ShareIntentProvider({ children }: { children: ReactNode }) {
  // Don't drop the share when the user briefly leaves the app (e.g. to the photo picker).
  const { hasShareIntent, shareIntent, resetShareIntent } = useExpoShareIntent({ resetOnBackground: false });

  const value = useMemo<ShareIntentState>(
    () => ({
      pending: hasShareIntent ? toPayload(shareIntent) : null,
      clear: () => resetShareIntent(),
    }),
    [hasShareIntent, shareIntent, resetShareIntent],
  );

  return <ShareIntentContext.Provider value={value}>{children}</ShareIntentContext.Provider>;
}
