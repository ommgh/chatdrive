// The chat list: home screen on phones, left pane on wide screens.
import type { ChatSummary } from "@chatdrive/core";
import { useGlobalSearchParams, usePathname } from "expo-router";
import { memo, useState } from "react";
import { FlatList, Platform, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ChatActions, ChatEditorSheet, leaveIfOpen } from "@/components/chat-editor";
import { itemPreview, relativeTime } from "@/components/format";
import { Icon } from "@/components/icon";
import type { MenuAnchor } from "@/components/overlay";
import { SyncIndicator } from "@/components/sync-indicator";
import { contextMenuProps } from "@/components/web-events";
import { AppText, ChatAvatar, Chip, EmptyState, IconButton, Spinner, Touchable } from "@/components/ui";
import { Radius, Spacing } from "@/constants/theme";
import { useChats } from "@/hooks/use-chats";
import { useOpen } from "@/hooks/use-navigation-helpers";
import { useIsWide, useTheme } from "@/hooks/use-theme";

export function ChatListPane() {
  const t = useTheme();
  const wide = useIsWide();
  const insets = useSafeAreaInsets();
  const open = useOpen();
  const pathname = usePathname();
  const params = useGlobalSearchParams<{ id?: string }>();
  const selectedId = pathname.startsWith("/chat/") ? params.id : undefined;
  const { chats, loading } = useChats();
  const [creating, setCreating] = useState(false);
  const [menu, setMenu] = useState<{ chat: ChatSummary; anchor: MenuAnchor | null } | null>(null);

  const header = (
    <View style={[styles.header, { paddingTop: insets.top + (Platform.OS === "web" ? 14 : 8) }]}>
      <View style={{ flex: 1, gap: 2 }}>
        <AppText variant="title" style={{ fontSize: wide ? 22 : 26 }}>
          Chat Drive
        </AppText>
        <SyncIndicator />
      </View>
      <IconButton icon="search" label="Search" onPress={() => open.search()} color={t.text} />
      <IconButton icon="settings" label="Settings" onPress={() => open.settings()} color={t.text} />
      {wide ? <IconButton icon="add" label="New chat" variant="filled" onPress={() => setCreating(true)} /> : null}
    </View>
  );

  const shortcuts = (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.shortcuts} style={{ flexGrow: 0 }}>
      <Chip icon="link" label="Links" onPress={() => open.library("links")} selected={pathname === "/library/links"} />
      <Chip icon="media" label="Media" onPress={() => open.library("media")} selected={pathname === "/library/media"} />
      <Chip icon="file" label="Files" onPress={() => open.library("files")} selected={pathname === "/library/files"} />
      <Chip icon="star" label="Starred" onPress={() => open.library("starred")} selected={pathname === "/library/starred"} />
    </ScrollView>
  );

  return (
    <View style={{ flex: 1, backgroundColor: t.surface }}>
      {header}
      {shortcuts}
      {loading && chats.length === 0 ? (
        <Spinner style={{ marginTop: 40 }} />
      ) : chats.length === 0 ? (
        <EmptyState icon="chats" title="No chats yet" message="Chats are folders. Make one for links, docs, recipes… then send it anything.">
          <View style={{ marginTop: Spacing.sm }}>
            <Chip icon="add" label="New chat" selected onPress={() => setCreating(true)} />
          </View>
        </EmptyState>
      ) : (
        <FlatList
          data={chats}
          keyExtractor={(c) => c.id}
          contentContainerStyle={{ paddingBottom: insets.bottom + (wide ? 16 : 96), paddingHorizontal: 8 }}
          renderItem={({ item }) => (
            <ChatRow
              chat={item}
              selected={item.id === selectedId}
              onPress={() => open.chat(item.id)}
              onMenu={(anchor) => setMenu({ chat: item, anchor })}
            />
          )}
        />
      )}

      {!wide ? (
        <Touchable
          onPress={() => setCreating(true)}
          accessibilityRole="button"
          accessibilityLabel="New chat"
          hoverStyle={{ backgroundColor: t.accentPressed }}
          style={[styles.fab, { backgroundColor: t.accent, bottom: insets.bottom + 20, shadowColor: t.shadow }]}
        >
          <Icon name="add" size={22} color={t.onAccent} />
          <AppText variant="bodyStrong" tone="onAccent">
            New chat
          </AppText>
        </Touchable>
      ) : null}

      <ChatEditorSheet visible={creating} onClose={() => setCreating(false)} onCreated={(c) => open.chat(c.id)} />
      <ChatActions
        chat={menu?.chat ?? null}
        menu={menu}
        onCloseMenu={() => setMenu(null)}
        afterDelete={leaveIfOpen(selectedId)}
      />
    </View>
  );
}

const ChatRow = memo(function ChatRow({
  chat,
  selected,
  onPress,
  onMenu,
}: {
  chat: ChatSummary;
  selected: boolean;
  onPress: () => void;
  onMenu: (anchor: MenuAnchor | null) => void;
}) {
  const t = useTheme();
  const preview = chat.last_item ? itemPreview(chat.last_item) : "Empty — send something";
  return (
    <Touchable
      onPress={onPress}
      onLongPress={() => onMenu(null)}
      delayLongPress={350}
      accessibilityRole="button"
      accessibilityLabel={`${chat.title}${chat.pinned ? ", pinned" : ""}`}
      accessibilityState={{ selected }}
      hoverStyle={{ backgroundColor: selected ? t.surfaceSelected : t.surfaceAlt }}
      style={[styles.row, selected && { backgroundColor: t.surfaceSelected }]}
      {...contextMenuProps(onMenu)}
    >
      <ChatAvatar emoji={chat.emoji} color={chat.color} title={chat.title} />
      <View style={styles.rowBody}>
        <View style={styles.rowTop}>
          <AppText variant="bodyStrong" numberOfLines={1} style={{ flexShrink: 1 }}>
            {chat.title}
          </AppText>
          {chat.pinned ? <Icon name="pin" size={13} color={t.textFaint} /> : null}
          <View style={{ flex: 1 }} />
          <AppText variant="caption" tone="faint">
            {relativeTime(chat.last_activity_at)}
          </AppText>
        </View>
        <AppText variant="small" tone="muted" numberOfLines={1}>
          {preview}
        </AppText>
      </View>
    </Touchable>
  );
});

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingLeft: Spacing.lg + 4,
    paddingRight: Spacing.sm,
    paddingBottom: Spacing.sm,
  },
  shortcuts: { gap: 8, paddingHorizontal: Spacing.lg, paddingBottom: Spacing.md, paddingTop: 4 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: Spacing.md,
    paddingHorizontal: Spacing.md,
    paddingVertical: 10,
    borderRadius: Radius.md,
  },
  rowBody: { flex: 1, minWidth: 0, gap: 2 },
  rowTop: { flexDirection: "row", alignItems: "center", gap: 6 },
  fab: {
    position: "absolute",
    right: 20,
    height: 52,
    paddingHorizontal: 20,
    borderRadius: 26,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    shadowOpacity: 1,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 6 },
    elevation: 6,
  },
});
