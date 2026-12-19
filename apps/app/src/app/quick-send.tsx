// Compact quick-send window for the desktop global hotkey (opened by the desktop shell at
// /quick-send in a small window). Pick a chat, type or paste, Enter sends, Esc closes.
import type { Id } from "@chatdrive/core";
import { useContext, useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, View, type ViewInstance } from "react-native";

import { ChatPickerList } from "@/components/chat-picker";
import { Composer } from "@/components/chat/composer";
import { Icon } from "@/components/icon";
import { useToast } from "@/components/overlay";
import { AppText, BrandMark, ChatAvatar, Glow, IconButton, Spinner, Touchable } from "@/components/ui";
import { Radius, Spacing } from "@/constants/theme";
import { useChats } from "@/hooks/use-chats";
import { useDropZone } from "@/hooks/use-drop-zone";
import { useTheme } from "@/hooks/use-theme";
import { closeQuickSend } from "@/components/desktop-bridge";
import { ClientContext, type LocalFile } from "@/lib/context";

const LAST_CHAT_KEY = "chatdrive.quickSend.chat";

function readLastChat(): Id | null {
  try {
    return Platform.OS === "web" ? window.localStorage.getItem(LAST_CHAT_KEY) : null;
  } catch {
    return null;
  }
}

export default function QuickSend() {
  const client = useContext(ClientContext);
  const t = useTheme();
  if (!client) {
    return (
      <View style={[styles.center, { backgroundColor: t.surface }]}>
        <Spinner />
      </View>
    );
  }
  return <QuickSendInner />;
}

function QuickSendInner() {
  const t = useTheme();
  const toast = useToast();
  const { chats } = useChats();
  const [chatId, setChatId] = useState<Id | null>(readLastChat);
  const [picking, setPicking] = useState(false);
  const [attachments, setAttachments] = useState<LocalFile[]>([]);
  const rootRef = useRef<ViewInstance>(null);
  const dragging = useDropZone(rootRef, (files) => setAttachments((prev) => [...prev, ...files]));

  const chat = chats.find((c) => c.id === chatId) ?? chats[0] ?? null;

  useEffect(() => {
    if (Platform.OS !== "web") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (picking) setPicking(false);
      else closeQuickSend();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [picking]);

  function choose(id: Id) {
    setChatId(id);
    setPicking(false);
    try {
      if (Platform.OS === "web") window.localStorage.setItem(LAST_CHAT_KEY, id);
    } catch {}
  }

  return (
    <View ref={rootRef} style={[styles.root, { backgroundColor: t.background }]}>
      <Glow height={200} strength={0.7} />
      <View style={[styles.bar, { borderBottomColor: t.border }]}>
        <Touchable onPress={() => setPicking((p) => !p)} style={styles.chatButton} accessibilityRole="button" accessibilityLabel="Choose chat">
          {chat ? <ChatAvatar emoji={chat.emoji} color={chat.color} title={chat.title} size={28} /> : null}
          <AppText variant="bodyStrong" numberOfLines={1} style={{ flexShrink: 1 }}>
            {chat?.title ?? "Choose a chat"}
          </AppText>
          <Icon name="chevronDown" size={18} color={t.textMuted} />
        </Touchable>
        <View style={{ flex: 1 }} />
        <AppText variant="label" tone="faint">
          Esc to close
        </AppText>
        <IconButton icon="close" label="Close" onPress={closeQuickSend} size={18} />
      </View>
      {picking ? (
        <View style={{ flex: 1, padding: Spacing.md }}>
          <ChatPickerList onPick={(c) => choose(c.id)} selectedId={chat?.id} autoFocus compact />
        </View>
      ) : (
        <>
          <View style={styles.hint}>
            <BrandMark size={26} />
            <AppText variant="small" tone="faint" style={{ textAlign: "center" }}>
              Type, paste an image or drop files. Enter sends to {chat?.title ?? "the chat"}.
            </AppText>
          </View>
          <Composer
            chatId={chat?.id ?? null}
            attachments={attachments}
            setAttachments={setAttachments}
            autoFocus
            compact
            placeholder={chat ? `Send to ${chat.title}…` : "Send…"}
            onSent={() => {
              toast.show(`Sent to ${chat?.title ?? "chat"}`);
              setTimeout(closeQuickSend, 700);
            }}
          />
        </>
      )}
      {dragging ? (
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.drop, { borderColor: t.accent, backgroundColor: t.accentSoft }]}>
          <AppText variant="heading" tone="accent">
            Drop to add
          </AppText>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  root: { flex: 1 },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: Spacing.sm,
    paddingVertical: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  chatButton: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 8, paddingVertical: 6, borderRadius: Radius.md, maxWidth: "60%" },
  hint: { flex: 1, alignItems: "center", justifyContent: "center", gap: 6, padding: Spacing.lg },
  drop: { alignItems: "center", justifyContent: "center", borderWidth: 2, borderStyle: "dashed", borderRadius: Radius.lg, margin: 6 },
});
