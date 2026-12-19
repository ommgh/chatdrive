// Views across all chats: all links, all media (grid), files, starred.
import type { Chat, Item, ItemKind } from "@chatdrive/core";
import { Image } from "expo-image";
import { useLocalSearchParams } from "expo-router";
import { useMemo, useState } from "react";
import { FlatList, Linking, StyleSheet, View } from "react-native";

import { useItemActions } from "@/components/chat/item-actions";
import { ItemBubble } from "@/components/chat/item-bubble";
import { duration, fileIcon, fileSize, hostOf, itemFilename, linkMeta, relativeTime } from "@/components/format";
import { Icon, type IconName } from "@/components/icon";
import { ScreenHeader } from "@/components/screen-header";
import { AppText, EmptyState, Glow, IconButton, Spinner, Touchable } from "@/components/ui";
import { contextMenuProps } from "@/components/web-events";
import { ChatMaxWidth, Radius, Spacing } from "@/constants/theme";
import { useBlobUri, useUpload } from "@/hooks/use-blob-uri";
import { useChats } from "@/hooks/use-chats";
import { useBlob, useItemsByKind, useStarred } from "@/hooks/use-items";
import { useOpen } from "@/hooks/use-navigation-helpers";
import { useTheme } from "@/hooks/use-theme";
import { useFiles } from "@/lib/context";

type Kind = "links" | "media" | "files" | "starred";

const META: Record<Kind, { title: string; icon: IconName; empty: string; kinds: ItemKind[] }> = {
  links: { title: "All links", icon: "link", empty: "Links you send to any chat show up here.", kinds: ["link"] },
  media: { title: "All media", icon: "media", empty: "Photos and videos from every chat show up here.", kinds: ["image", "video"] },
  files: { title: "Files", icon: "file", empty: "Documents, PDFs and audio from every chat show up here.", kinds: ["file", "audio"] },
  starred: { title: "Starred", icon: "star", empty: "Star an item (long-press or right-click it) to keep it here.", kinds: [] },
};

export default function LibraryScreen() {
  const { kind: raw } = useLocalSearchParams<{ kind: string }>();
  const kind: Kind = raw === "media" || raw === "files" || raw === "starred" ? raw : "links";
  return kind === "starred" ? <StarredView /> : <KindView key={kind} kind={kind} />;
}

function useChatMap(): Map<string, Pick<Chat, "id" | "title" | "emoji" | "color">> {
  const { chats } = useChats();
  return useMemo(() => new Map(chats.map((c) => [c.id, c])), [chats]);
}

function KindView({ kind }: { kind: Exclude<Kind, "starred"> }) {
  const t = useTheme();
  const meta = META[kind];
  const { items, loading, hasMore, loadMore } = useItemsByKind(meta.kinds);
  const chats = useChatMap();
  const actions = useItemActions();
  const [width, setWidth] = useState(0);
  const columns = Math.max(3, Math.min(8, Math.floor(width / 150)));
  const cell = width ? Math.floor((width - Spacing.sm * 2 - (columns - 1) * 4) / columns) : 0;

  const body =
    loading && items.length === 0 ? (
      <Spinner style={{ marginTop: 32 }} />
    ) : items.length === 0 ? (
      <EmptyState icon={meta.icon} title={`No ${kind} yet`} message={meta.empty} />
    ) : kind === "media" ? (
      width ? (
        <FlatList
          key={`grid-${columns}`}
          data={items}
          numColumns={columns}
          keyExtractor={(i) => i.id}
          columnWrapperStyle={{ gap: 4 }}
          contentContainerStyle={{ padding: Spacing.sm, gap: 4, paddingBottom: 40 }}
          onEndReached={() => hasMore && loadMore()}
          onEndReachedThreshold={0.5}
          renderItem={({ item }) => (
            <MediaCell item={item} size={cell} onPress={() => (item.kind === "image" ? actions.openImage(item) : undefined)} onMenu={actions.openMenu} />
          )}
        />
      ) : null
    ) : (
      <FlatList
        data={items}
        keyExtractor={(i) => i.id}
        contentContainerStyle={[styles.listContent, { maxWidth: ChatMaxWidth }]}
        onEndReached={() => hasMore && loadMore()}
        onEndReachedThreshold={0.5}
        ListFooterComponent={hasMore ? <Spinner style={{ margin: 16 }} /> : undefined}
        renderItem={({ item }) =>
          kind === "links" ? (
            <LinkRow item={item} chatTitle={chats.get(item.chat_id)?.title} onMenu={actions.openMenu} />
          ) : (
            <FileRow item={item} chatTitle={chats.get(item.chat_id)?.title} onMenu={actions.openMenu} />
          )
        }
      />
    );

  return (
    <View style={{ flex: 1, backgroundColor: t.background }}>
      <Glow height={260} strength={0.6} />
      <ScreenHeader title={meta.title} subtitle={items.length ? `${items.length}${hasMore ? "+" : ""} across all chats` : undefined} />
      <View style={{ flex: 1 }} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
        {body}
      </View>
      {actions.element}
    </View>
  );
}

function MediaCell({ item, size, onPress, onMenu }: { item: Item; size: number; onPress: () => void; onMenu: (i: Item, a: null | { x: number; y: number }) => void }) {
  const t = useTheme();
  const files = useFiles();
  const blob = useBlob(item.blob_id);
  const isVideo = item.kind === "video";
  const uri = useBlobUri(isVideo && !blob?.thumb_r2_key ? null : item.blob_id, "thumb");
  const upload = useUpload(item.blob_id);
  return (
    <Touchable
      onPress={isVideo ? () => void files.open(item.id) : onPress}
      onLongPress={() => onMenu(item, null)}
      {...contextMenuProps((a) => onMenu(item, a))}
      hoverStyle={{ opacity: 0.9 }}
      style={{ width: size, height: size, borderRadius: 6, overflow: "hidden", backgroundColor: isVideo ? "#0D0A16" : t.surfaceAlt }}
      accessibilityLabel={isVideo ? "Video" : "Photo"}
    >
      {uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} contentFit="cover" transition={120} recyclingKey={item.id} /> : null}
      {isVideo ? (
        <View style={styles.videoBadge}>
          <Icon name="play" size={14} color="#fff" />
          <AppText variant="caption" style={{ color: "#fff" }}>
            {duration(blob?.duration_ms)}
          </AppText>
        </View>
      ) : null}
      {upload && upload.status !== "done" ? (
        <View style={styles.cellProgress}>
          <View style={{ height: 3, width: `${Math.round(upload.progress * 100)}%`, backgroundColor: upload.status === "failed" ? t.danger : "#fff" }} />
        </View>
      ) : null}
    </Touchable>
  );
}

function LinkRow({ item, chatTitle, onMenu }: { item: Item; chatTitle?: string; onMenu: (i: Item, a: null | { x: number; y: number }) => void }) {
  const t = useTheme();
  const meta = linkMeta(item);
  const url = meta?.url ?? "";
  const image = useBlobUri(meta?.image_blob_id ?? null, "thumb");
  return (
    <Touchable
      onPress={() => void Linking.openURL(url)}
      onLongPress={() => onMenu(item, null)}
      {...contextMenuProps((a) => onMenu(item, a))}
      style={styles.row}
      accessibilityRole="link"
    >
      <View style={[styles.thumb, { backgroundColor: t.surfaceAlt }]}>
        {image ? <Image source={{ uri: image }} style={StyleSheet.absoluteFill} contentFit="cover" /> : <Icon name="link" size={22} color={t.textFaint} />}
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <AppText variant="bodyStrong" numberOfLines={1}>
          {meta?.title || hostOf(url)}
        </AppText>
        {meta?.description ? (
          <AppText variant="small" tone="muted" numberOfLines={1}>
            {meta.description}
          </AppText>
        ) : null}
        <AppText variant="label" tone="faint" numberOfLines={1} style={{ letterSpacing: 0.6 }}>
          {[meta?.site_name || hostOf(url), chatTitle, relativeTime(item.created_at)].filter(Boolean).join(" · ")}
        </AppText>
      </View>
      <IconButton icon="more" label="Actions" onPress={() => onMenu(item, null)} size={18} />
    </Touchable>
  );
}

function FileRow({ item, chatTitle, onMenu }: { item: Item; chatTitle?: string; onMenu: (i: Item, a: null | { x: number; y: number }) => void }) {
  const t = useTheme();
  const files = useFiles();
  const blob = useBlob(item.blob_id);
  const name = itemFilename(item);
  return (
    <Touchable
      onPress={() => void files.open(item.id)}
      onLongPress={() => onMenu(item, null)}
      {...contextMenuProps((a) => onMenu(item, a))}
      style={styles.row}
      accessibilityRole="button"
    >
      <View style={[styles.thumb, { backgroundColor: t.accentSoft }]}>
        <Icon name={item.kind === "audio" ? "audio" : fileIcon(name, blob?.mime)} size={22} color={t.accent} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <AppText variant="bodyStrong" numberOfLines={1}>
          {name}
        </AppText>
        <AppText variant="label" tone="faint" numberOfLines={1} style={{ letterSpacing: 0.6 }}>
          {[fileSize(blob?.size), chatTitle, relativeTime(item.created_at)].filter(Boolean).join(" · ")}
        </AppText>
      </View>
      <IconButton icon="download" label={`Save ${name}`} onPress={() => void files.save(item.id)} size={19} />
    </Touchable>
  );
}

function StarredView() {
  const t = useTheme();
  const { items, loading, hasMore, loadMore } = useStarred();
  const chats = useChatMap();
  const actions = useItemActions();
  const open = useOpen();
  const [width, setWidth] = useState(0);
  const bubbleMax = Math.max(220, Math.min(width - 28, ChatMaxWidth) * 0.78);
  return (
    <View style={{ flex: 1, backgroundColor: t.canvas }}>
      <Glow height={260} strength={0.6} />
      <ScreenHeader title="Starred" subtitle={items.length ? `${items.length}${hasMore ? "+" : ""} items` : undefined} />
      <View style={{ flex: 1 }} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
        {loading && items.length === 0 ? (
          <Spinner style={{ marginTop: 32 }} />
        ) : items.length === 0 ? (
          <EmptyState icon="star" title="Nothing starred" message={META.starred.empty} />
        ) : (
          <FlatList
            data={items}
            keyExtractor={(i) => i.id}
            contentContainerStyle={[styles.listContent, { maxWidth: ChatMaxWidth, paddingBottom: 40 }]}
            onEndReached={() => hasMore && loadMore()}
            renderItem={({ item }) => {
              const chat = chats.get(item.chat_id);
              return (
                <ItemBubble
                  item={item}
                  maxWidth={bubbleMax}
                  onMenu={actions.openMenu}
                  onOpenImage={actions.openImage}
                  header={
                    <Touchable onPress={() => open.chat(item.chat_id, item.id)} style={styles.starHeader} hoverStyle={{ opacity: 0.7 }}>
                      <AppText variant="label" tone="accent">
                        {chat ? `${chat.emoji ? chat.emoji + " " : ""}${chat.title}` : "Chat"} · {relativeTime(item.created_at)}
                      </AppText>
                      <Icon name="chevronRight" size={12} color={t.textFaint} />
                    </Touchable>
                  }
                />
              );
            }}
          />
        )}
      </View>
      {actions.element}
    </View>
  );
}

const styles = StyleSheet.create({
  listContent: { padding: Spacing.sm, width: "100%", alignSelf: "center" },
  row: { flexDirection: "row", alignItems: "center", gap: Spacing.md, padding: Spacing.sm, borderRadius: Radius.md },
  thumb: { width: 52, height: 52, borderRadius: 12, overflow: "hidden", alignItems: "center", justifyContent: "center" },
  videoBadge: {
    position: "absolute",
    left: 6,
    bottom: 6,
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 8,
    backgroundColor: "rgba(0,0,0,0.5)",
  },
  cellProgress: { position: "absolute", left: 0, right: 0, bottom: 0, height: 3, backgroundColor: "rgba(0,0,0,0.3)" },
  starHeader: { flexDirection: "row", alignItems: "center", gap: 2, marginTop: 14, marginBottom: 2, paddingHorizontal: 4, borderRadius: 6 },
});
