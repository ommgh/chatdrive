import type { ChatDriveClient, SyncTable } from "@chatdrive/core";
import { useCallback, useEffect, useRef, useState } from "react";

import { useClient } from "@/lib/context";

/**
 * Runs `query` against the local db and re-runs it whenever one of `tables` changes
 * (client.onChange fires after local writes and applied pulls).
 */
export function useLiveQuery<T>(
  query: (client: ChatDriveClient) => Promise<T>,
  deps: readonly unknown[],
  tables: readonly SyncTable[],
  initial: T,
): { data: T; loading: boolean; error: unknown; refresh: () => void } {
  const client = useClient();
  const [data, setData] = useState<T>(initial);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const queryRef = useRef(query);
  queryRef.current = query;
  const seq = useRef(0);

  const run = useCallback(() => {
    const n = ++seq.current;
    queryRef
      .current(client)
      .then((v) => {
        if (n !== seq.current) return;
        setData(v);
        setError(null);
        setLoading(false);
      })
      .catch((e: unknown) => {
        if (n !== seq.current) return;
        setError(e);
        setLoading(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, ...deps]);

  useEffect(() => {
    setLoading(true);
    run();
    const off = client.onChange((changed) => {
      if (changed.some((tb) => tables.includes(tb))) run();
    });
    return off;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run, client, tables.join(",")]);

  return { data, loading, error, refresh: run };
}

/** Same as useLiveQuery for paged lists: re-queries with a growing limit. */
export function usePagedQuery<T>(
  query: (client: ChatDriveClient, limit: number) => Promise<T[]>,
  deps: readonly unknown[],
  tables: readonly SyncTable[],
  pageSize = 50,
): { items: T[]; loading: boolean; hasMore: boolean; loadMore: () => void; refresh: () => void } {
  const [limit, setLimit] = useState(pageSize);
  // Reset the page count when the list identity changes.
  const key = JSON.stringify(deps);
  const lastKey = useRef(key);
  if (lastKey.current !== key) {
    lastKey.current = key;
    if (limit !== pageSize) setLimit(pageSize);
  }
  const { data, loading, refresh } = useLiveQuery<T[]>((c) => query(c, limit), [...deps, limit], tables, []);
  const hasMore = data.length >= limit;
  const loadingRef = useRef(false);
  loadingRef.current = loading;
  const loadMore = useCallback(() => {
    if (!hasMore || loadingRef.current) return;
    setLimit((l) => l + pageSize);
  }, [hasMore, pageSize]);
  return { items: data, loading, hasMore, loadMore, refresh };
}
