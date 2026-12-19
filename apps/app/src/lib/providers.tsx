// Real providers (owned by the app-platform workstream):
// ShareIntent → Auth (Neon Auth) → Client (sync engine over expo-sqlite, only while signed in)
// → Files (pick, hash, upload to R2, view/save).
import "./polyfills";

import type { ReactNode } from "react";

import { AuthProvider } from "./auth/auth-provider";
import { ClientProvider } from "./client-provider";
import { FilesProvider } from "./files/files-provider";
import { ShareIntentProvider } from "./share-intent/share-intent-provider";

export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <ShareIntentProvider>
      <AuthProvider>
        <ClientProvider>
          <FilesProvider>{children}</FilesProvider>
        </ClientProvider>
      </AuthProvider>
    </ShareIntentProvider>
  );
}
