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
import { AppText, BrandGradient, BrandMark, ChatAvatar, Chip, EmptyState, Glow, IconButton, Spinner, Touchable } from "@/components/ui";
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
      <View style={{ flex: 1, gap: 4 }}>
        <View style={styles.brandRow}>
          <BrandMark size={18} />
          <AppText variant="label" tone="muted">
            Chat Drive
          </AppText>
        </View>
        <View style={styles.titleRow}>
          <AppText variant="title" style={{ fontSize: wide ? 30 : 36, lineHeight: wide ? 36 : 42 }}>
            Chats
          </AppText>
          <SyncIndicator compact />
        </View>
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
    <View style={{ flex: 1, backgroundColor: t.background }}>
      <Glow height={260} strength={0.8} />
      {header}
      {shortcuts}
      {chats.length > 0 ? (
        <AppText variant="label" tone="faint" style={styles.section}>
          {`All chats · ${chats.length}`}
        </AppText>
      ) : null}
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
          hoverStyle={{ opacity: 0.9 }}
          style={[styles.fab, { bottom: insets.bottom + 20 }]}
        >
          <BrandGradient style={[StyleSheet.absoluteFill, { borderRadius: 28 }]} />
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
      hoverStyle={{ backgroundColor: selected ? t.surface : t.surfaceAlt }}
      style={[
        styles.row,
        selected && { backgroundColor: t.surface, borderColor: t.border, shadowColor: t.shadow, shadowOpacity: 1, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 1 },
      ]}
      {...contextMenuProps(onMenu)}
    >
      <ChatAvatar emoji={chat.emoji} color={chat.color} title={chat.title} />
      <View style={styles.rowBody}>
        <View style={styles.rowTop}>
          <AppText variant="bodyStrong" numberOfLines={1} style={{ flexShrink: 1 }}>
            {chat.title}
          </AppText>
          {chat.pinned ? <Icon name="pin" size={13} color={t.accent} /> : null}
          <View style={{ flex: 1 }} />
          <AppText variant="label" tone="faint" style={{ letterSpacing: 0.6 }}>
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
  brandRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  titleRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  section: { paddingHorizontal: Spacing.lg + 4, paddingBottom: 6 },
  shortcuts: { gap: 8, paddingHorizontal: Spacing.lg, paddingBottom: Spacing.lg, paddingTop: 8 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: Spacing.md,
    paddingHorizontal: Spacing.md,
    paddingVertical: 11,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: "transparent",
  },
  rowBody: { flex: 1, minWidth: 0, gap: 2 },
  rowTop: { flexDirection: "row", alignItems: "center", gap: 6 },
  fab: {
    position: "absolute",
    right: 20,
    height: 56,
    paddingHorizontal: 22,
    borderRadius: 28,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    shadowColor: "#7A45F0",
    shadowOpacity: 0.4,
    shadowRadius: 20,
    shadowOffset: { width: 0, height: 8 },
    elevation: 8,
  },
});
