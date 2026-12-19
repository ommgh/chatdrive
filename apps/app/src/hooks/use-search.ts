import type { ItemKind, SearchResult } from "@chatdrive/core";
import { useEffect, useState } from "react";

import { useLiveQuery } from "@/hooks/use-live-query";

export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

/** FTS search across all chats, debounced. Empty query → no results. */
export function useSearch(query: string, kinds: ItemKind[] | null, chatId?: string | null) {
  const q = useDebounced(query.trim(), 180);
  const kindKey = kinds?.join(",") ?? "";
  const { data, loading } = useLiveQuery(
    (c) =>
      q
        ? c.search(q, { kinds: kinds && kinds.length ? kinds : undefined, chatId: chatId ?? undefined, limit: 100 })
        : Promise.resolve([] as SearchResult[]),
    [q, kindKey, chatId],
    ["items", "chats"],
    [] as SearchResult[],
  );
  return { results: data, loading: loading || q !== query.trim(), query: q };
}
