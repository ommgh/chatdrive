// Pick a chat: move an item, send a share intent into a chat, quick send.
import type { ChatSummary, Id } from "@chatdrive/core";
import { useMemo, useState } from "react";
import { FlatList, StyleSheet, View } from "react-native";

import { ChatEditorSheet } from "@/components/chat-editor";
import { itemPreview } from "@/components/format";
import { Icon } from "@/components/icon";
import { Sheet } from "@/components/overlay";
import { AppText, ChatAvatar, Field, Touchable } from "@/components/ui";
import { Radius, Spacing } from "@/constants/theme";
import { useChats } from "@/hooks/use-chats";
import { useTheme } from "@/hooks/use-theme";

export function ChatPickerList({
  onPick,
  excludeId,
  selectedId,
  allowCreate = true,
  autoFocus,
  compact,
}: {
  onPick: (chat: Pick<ChatSummary, "id" | "title">) => void;
  excludeId?: Id;
  selectedId?: Id | null;
  allowCreate?: boolean;
  autoFocus?: boolean;
  compact?: boolean;
}) {
  const t = useTheme();
  const { chats } = useChats();
  const [filter, setFilter] = useState("");
  const [creating, setCreating] = useState(false);
  const list = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return chats.filter((c) => c.id !== excludeId && (!f || c.title.toLowerCase().includes(f)));
  }, [chats, filter, excludeId]);

  return (
    <View style={{ flex: 1, gap: Spacing.sm }}>
      <Field icon="search" value={filter} onChangeText={setFilter} placeholder="Find a chat" autoFocus={autoFocus} accessibilityLabel="Find a chat" />
      <FlatList
        data={list}
        keyExtractor={(c) => c.id}
        keyboardShouldPersistTaps="handled"
        ListHeaderComponent={
          allowCreate ? (
            <Touchable onPress={() => setCreating(true)} style={styles.row} accessibilityRole="button">
              <View style={[styles.newIcon, { backgroundColor: t.accentSoft, width: compact ? 32 : 40, height: compact ? 32 : 40 }]}>
                <Icon name="add" size={20} color={t.accent} />
              </View>
              <AppText variant="bodyStrong" tone="accent">
                New chat
              </AppText>
            </Touchable>
          ) : undefined
        }
        renderItem={({ item }) => (
          <Touchable
            onPress={() => onPick(item)}
            style={[styles.row, item.id === selectedId && { backgroundColor: t.surfaceSelected }]}
            accessibilityRole="button"
            accessibilityLabel={item.title}
          >
            <ChatAvatar emoji={item.emoji} color={item.color} title={item.title} size={compact ? 32 : 40} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <AppText variant="bodyStrong" numberOfLines={1}>
                {item.title}
              </AppText>
              {!compact && item.last_item ? (
                <AppText variant="small" tone="faint" numberOfLines={1}>
                  {itemPreview(item.last_item)}
                </AppText>
              ) : null}
            </View>
            {item.id === selectedId ? <Icon name="check" size={18} color={t.accent} /> : null}
          </Touchable>
        )}
        ListEmptyComponent={
          <AppText tone="faint" style={{ textAlign: "center", padding: Spacing.lg }}>
            No chats match.
          </AppText>
        }
      />
      <ChatEditorSheet visible={creating} onClose={() => setCreating(false)} onCreated={(c) => onPick(c)} />
    </View>
  );
}

export function ChatPickerSheet({
  visible,
  onClose,
  onPick,
  title = "Move to…",
  excludeId,
}: {
  visible: boolean;
  onClose: () => void;
  onPick: (chat: Pick<ChatSummary, "id" | "title">) => void;
  title?: string;
  excludeId?: Id;
}) {
  return (
    <Sheet visible={visible} onClose={onClose} title={title} scrollable={false}>
      <View style={{ height: 420, paddingHorizontal: Spacing.lg }}>
        <ChatPickerList
          excludeId={excludeId}
          onPick={(c) => {
            onClose();
            onPick(c);
          }}
        />
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: Spacing.md,
    paddingHorizontal: Spacing.sm,
    paddingVertical: 8,
    borderRadius: Radius.md,
  },
  newIcon: { borderRadius: 12, alignItems: "center", justifyContent: "center" },
});
