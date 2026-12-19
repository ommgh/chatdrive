import type { Chat, ChatSummary, Id, SyncTable } from "@chatdrive/core";

import { useLiveQuery } from "@/hooks/use-live-query";

const CHAT_TABLES: SyncTable[] = ["chats", "items"];

/** Chats for the list: pinned first, then by last activity. */
export function useChats(): { chats: ChatSummary[]; loading: boolean } {
  const { data, loading } = useLiveQuery((c) => c.listChats(), [], CHAT_TABLES, [] as ChatSummary[]);
  return { chats: sortChats(data), loading };
}

export function sortChats(chats: ChatSummary[]): ChatSummary[] {
  return [...chats].sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return b.last_activity_at.localeCompare(a.last_activity_at);
  });
}

export function useChat(id: Id | null | undefined): { chat: Chat | null; loading: boolean } {
  const { data, loading } = useLiveQuery(
    (c) => (id ? c.getChat(id) : Promise.resolve(null)),
    [id],
    ["chats"],
    null as Chat | null,
  );
  return { chat: data, loading };
}
