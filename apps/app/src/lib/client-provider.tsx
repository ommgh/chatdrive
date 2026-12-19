// While signed in: opens the user's SQLite db, creates and starts the sync client, and feeds it
// app-state and network hints. Explicit sign-out wipes the local db (client.wipe()).
import { createClient, type ChatDriveClient } from "@chatdrive/core";
import * as Network from "expo-network";
import { useEffect, useState, type ReactNode } from "react";
import { AppState, Platform, View } from "react-native";

import { AppBadge, AppText, Button } from "@/components/ui";
import { useTheme } from "@/hooks/use-theme";

import { useAuthInternals } from "@/lib/auth/auth-provider";
import { API_URL } from "@/lib/config";
import { ClientContext, useAuth } from "@/lib/context";
import { openLocalDb } from "@/lib/db/local-db";
import { deviceName } from "@/lib/device";

function isOnline(s: Network.NetworkState): boolean {
  return s.isConnected !== false && s.isInternetReachable !== false;
}

export function ClientProvider({ children }: { children: ReactNode }) {
  const t = useTheme();
  const { status, user, signOut } = useAuth();
  const { getToken, registerSignOutHook } = useAuthInternals();
  const [client, setClient] = useState<ChatDriveClient | null>(null);
  const userId = status === "signedIn" ? (user?.id ?? null) : null;
  const [failed, setFailed] = useState<{ userId: string; message: string } | null>(null);
  const failure = failed && failed.userId === userId ? failed.message : null;

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    let c: ChatDriveClient | null = null;
    let closeDb: (() => Promise<void>) | undefined;
    const subs: (() => void)[] = [];

    (async () => {
      const db = await openLocalDb(userId);
      closeDb = db.close?.bind(db);
      if (cancelled) {
        await closeDb?.();
        return;
      }
      c = createClient({
        db,
        api: { baseUrl: API_URL, getToken },
        userId,
        deviceName: deviceName(),
        onError: (e) => console.warn("[sync]", e),
      });
      await c.start();
      if (cancelled) {
        c.stop();
        return;
      }

      subs.push(registerSignOutHook(async () => c?.wipe()));
      const appState = AppState.addEventListener("change", (s) => c?.setActive(s === "active"));
      subs.push(() => appState.remove());
      const net = Network.addNetworkStateListener((s) => c?.setOnline(isOnline(s)));
      subs.push(() => net.remove());
      Network.getNetworkStateAsync()
        .then((s) => c?.setOnline(isOnline(s)))
        .catch(() => {});
      setClient(c);
    })().catch((e) => {
      console.error("local database failed to open", e);
      if (!cancelled) setFailed({ userId, message: `${e instanceof Error ? e.message : String(e)}${storageDiagnostics()}` });
    });

    return () => {
      cancelled = true;
      for (const off of subs) off();
      setClient(null);
      c?.stop();
      void closeDb?.().catch(() => {});
    };
  }, [userId, getToken, registerSignOutHook]);

  if (userId && !client) {
    // Opening the db takes a moment; the splash screen covers it. If it fails (e.g. web without
    // cross-origin isolation), say so instead of rendering screens that need the client.
    if (!failure) return null;
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14, backgroundColor: t.background }}>
        <AppBadge size={64} />
        <AppText variant="title" style={{ textAlign: "center", marginTop: 8 }}>
          Can&apos;t open local storage
        </AppText>
        {Platform.OS === "web" ? (
          <AppText tone="muted" style={{ textAlign: "center", maxWidth: 420 }}>
            If Chat Drive is open in another tab or window, close it and try again.
          </AppText>
        ) : null}
        <AppText variant="mono" tone="faint" selectable style={{ textAlign: "center", maxWidth: 520 }}>
          {failure}
        </AppText>
        <View style={{ flexDirection: "row", gap: 10, marginTop: 8 }}>
          {Platform.OS === "web" ? <Button title="Try again" onPress={() => globalThis.location?.reload()} /> : null}
          <Button title="Sign out" variant="secondary" onPress={() => void signOut()} />
        </View>
      </View>
    );
  }

  return <ClientContext.Provider value={userId ? client : null}>{children}</ClientContext.Provider>;
}

/** Web: what the local database needs, for the error screen (empty on native). */
function storageDiagnostics(): string {
  if (Platform.OS !== "web") return "";
  const g = globalThis as { crossOriginIsolated?: boolean; SharedArrayBuffer?: unknown; navigator?: { storage?: { getDirectory?: unknown } } };
  const yes = (v: unknown) => (v ? "yes" : "no");
  return ` (cross-origin isolated: ${yes(g.crossOriginIsolated)}, SharedArrayBuffer: ${yes(g.SharedArrayBuffer)}, OPFS: ${yes(g.navigator?.storage?.getDirectory)})`;
}
