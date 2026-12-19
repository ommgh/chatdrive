import type { ChatDriveClient, SyncTable } from "@chatdrive/core";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { useClient } from "@/lib/context";

/**
 * Runs `query` against the local db and re-runs it whenever one of `tables` changes
 * (client.onChange fires after local writes and applied pulls). `deps` must be JSON-serializable
 * (ids, kinds, limits, search strings): they are compared by value.
 */
export function useLiveQuery<T>(
  query: (client: ChatDriveClient) => Promise<T>,
  deps: readonly unknown[],
  tables: readonly SyncTable[],
  initial: T,
): { data: T; loading: boolean; error: unknown; refresh: () => void } {
  const client = useClient();
  const queryRef = useRef(query);
  useLayoutEffect(() => {
    queryRef.current = query;
  });
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((n) => n + 1), []);
  const tablesKey = tables.join(",");
  // The result is tagged with the key it was loaded for; `loading` is true until the current
  // key's first result arrives (the previous data stays visible meanwhile).
  const key = `${tablesKey}|${tick}|${JSON.stringify(deps)}`;
  const [state, setState] = useState<{ key: string | null; data: T; error: unknown }>({
    key: null,
    data: initial,
    error: null,
  });

  useEffect(() => {
    let alive = true;
    let seq = 0;
    const run = () => {
      const n = ++seq;
      queryRef.current(client).then(
        (data) => {
          if (alive && n === seq) setState({ key, data, error: null });
        },
        (error: unknown) => {
          if (alive && n === seq) setState((s) => ({ key, data: s.data, error }));
        },
      );
    };
    run();
    const watched = tablesKey.split(",");
    const off = client.onChange((changed) => {
      if (changed.some((tb) => watched.includes(tb))) run();
    });
    return () => {
      alive = false;
      off();
    };
  }, [client, key, tablesKey]);

  return { data: state.data, loading: state.key !== key, error: state.error, refresh };
}

/** Same as useLiveQuery for paged lists: re-queries with a growing limit. */
export function usePagedQuery<T>(
  query: (client: ChatDriveClient, limit: number) => Promise<T[]>,
  deps: readonly unknown[],
  tables: readonly SyncTable[],
  pageSize = 50,
): { items: T[]; loading: boolean; hasMore: boolean; loadMore: () => void; refresh: () => void } {
  // The page count resets when the list identity (deps) changes.
  const key = JSON.stringify(deps);
  const [paging, setPaging] = useState({ key, limit: pageSize });
  const limit = paging.key === key ? paging.limit : pageSize;
  const { data, loading, refresh } = useLiveQuery<T[]>((c) => query(c, limit), [...deps, limit], tables, []);
  const hasMore = data.length >= limit;
  const loadMore = useCallback(() => {
    if (!hasMore || loading) return;
    setPaging((p) => ({ key, limit: (p.key === key ? p.limit : pageSize) + pageSize }));
  }, [hasMore, loading, key, pageSize]);
  return { items: data, loading, hasMore, loadMore, refresh };
}
