import { useLocalSearchParams } from "expo-router";

import { ChatView } from "@/components/chat/chat-view";

export default function ChatScreen() {
  const { id, item } = useLocalSearchParams<{ id: string; item?: string }>();
  // Keyed by id so switching chats in the two-pane layout starts fresh (scroll, paging, drafts).
  return <ChatView key={id} chatId={id} focusItemId={item} />;
}
