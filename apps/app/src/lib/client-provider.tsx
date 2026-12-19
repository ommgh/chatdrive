// While signed in: opens the user's SQLite db, creates and starts the sync client, and feeds it
// app-state and network hints. Explicit sign-out wipes the local db (client.wipe()).
import { createClient, type ChatDriveClient } from "@chatdrive/core";
import * as Network from "expo-network";
import { useEffect, useState, type ReactNode } from "react";
import { AppState, Pressable, Text, View } from "react-native";

import { useAuthInternals } from "@/lib/auth/auth-provider";
import { API_URL } from "@/lib/config";
import { ClientContext, useAuth } from "@/lib/context";
import { openLocalDb } from "@/lib/db/local-db";
import { deviceName } from "@/lib/device";

function isOnline(s: Network.NetworkState): boolean {
  return s.isConnected !== false && s.isInternetReachable !== false;
}

export function ClientProvider({ children }: { children: ReactNode }) {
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
      if (!cancelled) setFailed({ userId, message: e instanceof Error ? e.message : String(e) });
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
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 12 }}>
        <Text style={{ fontSize: 17, fontWeight: "600" }}>Chat Drive can&apos;t open its local storage</Text>
        <Text style={{ textAlign: "center", opacity: 0.7 }}>{failure}</Text>
        <Pressable onPress={() => void signOut()} style={{ padding: 12 }}>
          <Text style={{ color: "#208AEF" }}>Sign out</Text>
        </Pressable>
      </View>
    );
  }

  return <ClientContext.Provider value={userId ? client : null}>{children}</ClientContext.Provider>;
}
