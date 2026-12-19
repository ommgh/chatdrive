// A chat: header, inverted list of items with date separators, drop zone and composer.
import type { Id, Item } from "@chatdrive/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { FlatList, KeyboardAvoidingView, Platform, StyleSheet, View, type ViewInstance } from "react-native";

import { ChatActions, leaveIfOpen } from "@/components/chat-editor";
import { Composer } from "@/components/chat/composer";
import { useItemActions } from "@/components/chat/item-actions";
import { ItemBubble } from "@/components/chat/item-bubble";
import { dayLabel, sameDay } from "@/components/format";
import type { MenuAnchor } from "@/components/overlay";
import { ScreenHeader } from "@/components/screen-header";
import { SyncIndicator } from "@/components/sync-indicator";
import { AppBadge, AppText, ChatAvatar, EmptyState, Glow, IconButton, Spinner } from "@/components/ui";
import { anchorFromPress } from "@/components/web-events";
import { ChatMaxWidth, Radius } from "@/constants/theme";
import { useChat } from "@/hooks/use-chats";
import { useDropZone } from "@/hooks/use-drop-zone";
import { useItems } from "@/hooks/use-items";
import { useOpen } from "@/hooks/use-navigation-helpers";
import { useTheme } from "@/hooks/use-theme";
import type { LocalFile } from "@/lib/context";

type Row = { type: "item"; key: string; item: Item; grouped: boolean } | { type: "day"; key: string; label: string };

/** Items are newest first (the list is inverted), so the separator goes after the oldest item of a day. */
function buildRows(items: Item[]): Row[] {
  const rows: Row[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    const older = items[i + 1];
    const grouped = !!older && sameDay(older.created_at, item.created_at) && Date.parse(item.created_at) - Date.parse(older.created_at) < 5 * 60 * 1000;
    rows.push({ type: "item", key: item.id, item, grouped });
    if (!older || !sameDay(older.created_at, item.created_at)) {
      rows.push({ type: "day", key: `day-${item.created_at.slice(0, 10)}-${item.id}`, label: dayLabel(item.created_at) });
    }
  }
  return rows;
}

export function ChatView({ chatId, focusItemId }: { chatId: Id; focusItemId?: Id }) {
  const t = useTheme();
  const open = useOpen();
  const { chat, loading: chatLoading } = useChat(chatId);
  const { items, loading, hasMore, loadMore } = useItems(chatId);
  const rows = useMemo(() => buildRows(items), [items]);
  const actions = useItemActions();
  const [attachments, setAttachments] = useState<LocalFile[]>([]);
  const [chatMenu, setChatMenu] = useState<{ anchor: MenuAnchor | null } | null>(null);
  const [width, setWidth] = useState(0);
  const [highlight, setHighlight] = useState<Id | null>(null);
  const listRef = useRef<FlatList<Row>>(null);
  const rootRef = useRef<ViewInstance>(null);

  const dragging = useDropZone(rootRef, (files) => setAttachments((prev) => [...prev, ...files]));

  // Search result → scroll near the item (best effort: page back until it is loaded).
  const focusDone = useRef<Id | null>(null);
  const pagesTried = useRef(0);
  useEffect(() => {
    if (!focusItemId || focusDone.current === focusItemId || loading) return;
    const index = rows.findIndex((r) => r.type === "item" && r.item.id === focusItemId);
    if (index >= 0) {
      focusDone.current = focusItemId;
      setTimeout(() => {
        setHighlight(focusItemId);
        listRef.current?.scrollToIndex({ index, viewPosition: 0.5, animated: true });
      }, 120);
      setTimeout(() => setHighlight(null), 2600);
    } else if (hasMore && pagesTried.current < 20) {
      pagesTried.current++;
      loadMore();
    }
  }, [focusItemId, rows, loading, hasMore, loadMore]);

  const bubbleMax = Math.max(220, Math.min(width - 28, ChatMaxWidth) * 0.78);

  if (!chat && !chatLoading) {
    return (
      <View style={{ flex: 1, backgroundColor: t.canvas }}>
        <ScreenHeader title="Not found" />
        <EmptyState icon="chats" title="This chat doesn't exist" message="It may have been deleted on another device." />
      </View>
    );
  }

  return (
    <View ref={rootRef} style={{ flex: 1, backgroundColor: t.canvas }}>
      <Glow height={260} strength={0.5} from="bottom" />
      <ScreenHeader
        left={chat ? <ChatAvatar emoji={chat.emoji} color={chat.color} title={chat.title} size={38} /> : null}
        title={chat?.title ?? " "}
        subtitle={<SyncIndicator />}
        right={
          <>
            <IconButton icon="search" label="Search in this chat" onPress={() => open.search(chatId)} color={t.textMuted} />
            <IconButton icon="more" label="Chat options" onPress={(e) => setChatMenu({ anchor: anchorFromPress(e) })} color={t.textMuted} />
          </>
        }
      />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "web" ? undefined : "padding"}>
        <View style={{ flex: 1 }} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
          {loading && items.length === 0 ? (
            <Spinner style={{ marginTop: 40 }} />
          ) : items.length === 0 ? (
            <EmptyState
              icon="inbox"
              title="Send yourself anything"
              message={
                Platform.OS === "web"
                  ? "Type a note, paste a link or an image, or drop files here. It syncs to all your devices."
                  : "Type a note, paste a link, or attach photos and files. It syncs to all your devices."
              }
            />
          ) : (
            <FlatList
              ref={listRef}
              inverted
              data={rows}
              keyExtractor={(r) => r.key}
              style={{ flex: 1 }}
              contentContainerStyle={[styles.listContent, { maxWidth: ChatMaxWidth }]}
              onEndReached={() => hasMore && loadMore()}
              onEndReachedThreshold={0.4}
              initialNumToRender={20}
              maxToRenderPerBatch={20}
              windowSize={11}
              keyboardShouldPersistTaps="handled"
              keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
              onScrollToIndexFailed={(info) => {
                listRef.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: true });
                setTimeout(() => listRef.current?.scrollToIndex({ index: info.index, viewPosition: 0.5, animated: true }), 250);
              }}
              ListFooterComponent={hasMore ? <Spinner style={{ marginVertical: 16 }} /> : <View style={{ height: 12 }} />}
              renderItem={({ item: row }) =>
                row.type === "day" ? (
                  <DaySeparator label={row.label} />
                ) : (
                  <ItemBubble
                    item={row.item}
                    grouped={row.grouped}
                    highlighted={highlight === row.item.id}
                    onMenu={actions.openMenu}
                    onOpenImage={actions.openImage}
                    maxWidth={bubbleMax}
                  />
                )
              }
            />
          )}
        </View>
        <Composer
          chatId={chat?.id ?? null}
          attachments={attachments}
          setAttachments={setAttachments}
          onSent={() => listRef.current?.scrollToOffset({ offset: 0, animated: true })}
          autoFocus={Platform.OS === "web"}
        />
      </KeyboardAvoidingView>

      {dragging ? (
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.dropOverlay, { backgroundColor: t.overlay }]}>
          <View style={[styles.dropCard, { backgroundColor: t.surface, borderColor: t.accent }]}>
            <AppBadge size={64} />
            <AppText variant="title" style={{ textAlign: "center" }}>Drop to add to {chat?.title ?? "this chat"}</AppText>
            <AppText tone="muted">Original quality, any size.</AppText>
          </View>
        </View>
      ) : null}

      {actions.element}
      <ChatActions chat={chat} menu={chatMenu} onCloseMenu={() => setChatMenu(null)} afterDelete={leaveIfOpen(chatId)} />
    </View>
  );
}

function DaySeparator({ label }: { label: string }) {
  const t = useTheme();
  return (
    <View style={styles.day}>
      <View style={[styles.dayPill, { backgroundColor: t.surface, borderColor: t.border }]}>
        <AppText variant="label" tone="muted" style={{ letterSpacing: 1 }}>
          {label}
        </AppText>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  listContent: { paddingVertical: 10, width: "100%", alignSelf: "center" },
  day: { alignItems: "center", marginTop: 18, marginBottom: 6 },
  dayPill: { paddingHorizontal: 12, paddingVertical: 5, borderRadius: Radius.pill, borderWidth: 1 },
  dropOverlay: { alignItems: "center", justifyContent: "center", padding: 24 },
  dropCard: {
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 40,
    paddingVertical: 32,
    borderRadius: Radius.xl,
    borderWidth: 2,
    borderStyle: "dashed",
  },
});
