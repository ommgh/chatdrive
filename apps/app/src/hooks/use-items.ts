import type { Blob, Id, Item, ItemKind, SyncTable } from "@chatdrive/core";

import { useLiveQuery, usePagedQuery } from "@/hooks/use-live-query";

const ITEM_TABLES: SyncTable[] = ["items"];

/** Items of a chat, newest first, paged. */
export function useItems(chatId: Id | null | undefined, pageSize = 60) {
  return usePagedQuery<Item>(
    (c, limit) => (chatId ? c.listItems(chatId, { limit }) : Promise.resolve([])),
    [chatId],
    ITEM_TABLES,
    pageSize,
  );
}

/** Items across all chats by kind, newest first ("all links", "all media"). */
export function useItemsByKind(kinds: ItemKind[], pageSize = 60) {
  return usePagedQuery<Item>((c, limit) => c.listItemsByKind(kinds, { limit }), [kinds.join(",")], ITEM_TABLES, pageSize);
}

export function useStarred(pageSize = 60) {
  return usePagedQuery<Item>((c, limit) => c.listStarred({ limit }), [], ITEM_TABLES, pageSize);
}

export function useBlob(blobId: Id | null | undefined): Blob | null {
  const { data } = useLiveQuery(
    (c) => (blobId ? c.getBlob(blobId) : Promise.resolve(null)),
    [blobId],
    ["blobs"],
    null as Blob | null,
  );
  return data;
}
