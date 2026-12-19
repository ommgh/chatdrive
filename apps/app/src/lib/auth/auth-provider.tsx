// Provides AuthContext (src/lib/context.ts) on top of NeonAuthClient.
//
// Offline-first: a stored session signs the user in immediately at launch (status "signedIn"
// from the cached profile), then the session is checked with the server in the background.
// signIn/signUp never reject: on failure they set `error` and leave status "signedOut".

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AppState } from "react-native";

import { NEON_AUTH_URL } from "@/lib/config";
import { AuthContext, type AuthState, type AuthUser } from "@/lib/context";

import { authErrorMessage, NeonAuthClient } from "./neon-auth";

interface AuthInternals {
  getToken: () => Promise<string | null>;
  /** Runs before an explicit sign-out (the sync client wipes the local db). */
  registerSignOutHook: (fn: () => Promise<void>) => () => void;
}

const AuthInternalsContext = createContext<AuthInternals | null>(null);

export function useAuthInternals(): AuthInternals {
  const v = useContext(AuthInternalsContext);
  if (!v) throw new Error("useAuthInternals outside AuthProvider");
  return v;
}

let singleton: NeonAuthClient | null = null;
function authClient(): NeonAuthClient {
  singleton ??= new NeonAuthClient(NEON_AUTH_URL);
  return singleton;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const client = authClient();
  const [status, setStatus] = useState<AuthState["status"]>("loading");
  const [user, setUser] = useState<AuthUser | null>(null);
  const [error, setError] = useState<string | null>(null);
  const hooks = useRef(new Set<() => Promise<void>>());

  const applyUser = useCallback((u: AuthUser | null) => {
    setUser(u);
    setStatus(u ? "signedIn" : "signedOut");
  }, []);

  useEffect(() => {
    let cancelled = false;
    const off = client.onSessionInvalid(() => {
      if (!cancelled) applyUser(null);
    });
    (async () => {
      const cached = await client.init().catch(() => null);
      if (cancelled) return;
      applyUser(cached);
      if (cached) {
        const fresh = await client.refreshSession();
        if (cancelled) return;
        if (fresh === null) applyUser(null);
        else if (fresh) setUser((prev) => (JSON.stringify(prev) === JSON.stringify(fresh) ? prev : fresh));
      }
    })();
    // Re-check the session when the app comes back (it may have expired or been revoked).
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active" && client.currentUser) {
        client.refreshSession().then((fresh) => {
          if (!cancelled && fresh === null) applyUser(null);
        });
      }
    });
    return () => {
      cancelled = true;
      off();
      sub.remove();
    };
  }, [client, applyUser]);

  const signIn = useCallback(
    async (email: string, password: string) => {
      setError(null);
      try {
        applyUser(await client.signIn(email.trim(), password));
      } catch (e) {
        setError(authErrorMessage(e));
      }
    },
    [client, applyUser],
  );

  const signUp = useCallback(
    async (input: { email: string; password: string; name: string }) => {
      setError(null);
      try {
        applyUser(await client.signUp({ ...input, email: input.email.trim(), name: input.name.trim() }));
      } catch (e) {
        setError(authErrorMessage(e));
      }
    },
    [client, applyUser],
  );

  const signOut = useCallback(async () => {
    setError(null);
    for (const fn of [...hooks.current]) {
      try {
        await fn();
      } catch (e) {
        console.warn("sign-out hook failed", e);
      }
    }
    await client.signOut();
    applyUser(null);
  }, [client, applyUser]);

  const state = useMemo<AuthState>(
    () => ({ status, user, error, signIn, signUp, signOut }),
    [status, user, error, signIn, signUp, signOut],
  );

  const internals = useMemo<AuthInternals>(
    () => ({
      getToken: () => client.getToken(),
      registerSignOutHook: (fn) => {
        hooks.current.add(fn);
        return () => hooks.current.delete(fn);
      },
    }),
    [client],
  );

  return (
    <AuthContext.Provider value={state}>
      <AuthInternalsContext.Provider value={internals}>{children}</AuthInternalsContext.Provider>
    </AuthContext.Provider>
  );
}
