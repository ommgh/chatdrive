// Actions on an item (copy, star, move, save/open, delete) and the full-screen image viewer.
import type { Item } from "@chatdrive/core";
import * as Clipboard from "expo-clipboard";
import { Image } from "expo-image";
import { useState } from "react";
import { Linking, Modal, Platform, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ChatPickerSheet } from "@/components/chat-picker";
import { itemFilename, linkMeta } from "@/components/format";
import { ActionMenu, ConfirmDialog, useToast, type MenuAction, type MenuAnchor } from "@/components/overlay";
import { AppText, IconButton, Spinner } from "@/components/ui";
import { useBlobUri } from "@/hooks/use-blob-uri";
import { useClient, useFiles } from "@/lib/context";

/** State + rendering for an item's action menu. Call `open(item, anchor)` from bubbles. */
export function useItemActions() {
  const [menu, setMenu] = useState<{ item: Item; anchor: MenuAnchor | null } | null>(null);
  const [viewer, setViewer] = useState<Item | null>(null);
  return {
    openMenu: (item: Item, anchor: MenuAnchor | null) => setMenu({ item, anchor }),
    openImage: (item: Item) => setViewer(item),
    element: (
      <>
        <ItemActionMenu menu={menu} onClose={() => setMenu(null)} onView={setViewer} />
        <ImageViewer item={viewer} onClose={() => setViewer(null)} />
      </>
    ),
  };
}

function copyText(item: Item): string | null {
  if (item.kind === "link") return linkMeta(item)?.url ?? item.text;
  if (item.kind === "text") return item.text;
  return item.text || null;
}

function ItemActionMenu({
  menu,
  onClose,
  onView,
}: {
  menu: { item: Item; anchor: MenuAnchor | null } | null;
  onClose: () => void;
  onView: (item: Item) => void;
}) {
  const client = useClient();
  const files = useFiles();
  const toast = useToast();
  const [moving, setMoving] = useState<Item | null>(null);
  const [deleting, setDeleting] = useState<Item | null>(null);
  const item = menu?.item ?? null;

  const actions: MenuAction[] = [];
  if (item) {
    const text = copyText(item);
    if (text) {
      actions.push({
        key: "copy",
        label: item.kind === "link" ? "Copy link" : "Copy text",
        icon: "copy",
        onPress: async () => {
          await Clipboard.setStringAsync(text);
          toast.show("Copied");
        },
      });
    }
    if (item.kind === "link") {
      const url = linkMeta(item)?.url;
      if (url) actions.push({ key: "open", label: "Open link", icon: "open", onPress: () => void Linking.openURL(url) });
    }
    if (item.kind === "image") actions.push({ key: "view", label: "View", icon: "photo", onPress: () => onView(item) });
    if (item.blob_id) {
      actions.push({ key: "open", label: "Open", icon: "open", onPress: () => void files.open(item.id) });
      actions.push({
        key: "save",
        label: Platform.OS === "web" ? "Download" : "Save / share",
        icon: Platform.OS === "web" ? "download" : "share",
        onPress: () => void files.save(item.id),
      });
    }
    actions.push({
      key: "star",
      label: item.starred ? "Unstar" : "Star",
      icon: "star",
      onPress: () => {
        void client.updateItem(item.id, { starred: !item.starred });
        toast.show(item.starred ? "Removed from Starred" : "Starred", { icon: "star" });
      },
    });
    actions.push({ key: "move", label: "Move to chat…", icon: "move", onPress: () => setMoving(item) });
    actions.push({ key: "delete", label: "Delete", icon: "trash", destructive: true, onPress: () => setDeleting(item) });
  }

  const title = item ? (item.kind === "file" || item.kind === "audio" ? itemFilename(item) : undefined) : undefined;

  return (
    <>
      <ActionMenu visible={!!menu} onClose={onClose} actions={actions} anchor={menu?.anchor} title={title} />
      <ChatPickerSheet
        visible={!!moving}
        onClose={() => setMoving(null)}
        excludeId={moving?.chat_id}
        onPick={async (chat) => {
          if (!moving) return;
          await client.updateItem(moving.id, { chat_id: chat.id });
          toast.show(`Moved to ${chat.title}`, { icon: "move" });
        }}
      />
      <ConfirmDialog
        visible={!!deleting}
        onClose={() => setDeleting(null)}
        title="Delete this item?"
        message="It is removed from all your devices."
        onConfirm={async () => {
          if (!deleting) return;
          await client.deleteItem(deleting.id);
          toast.show("Deleted", { icon: "trash" });
        }}
      />
    </>
  );
}

export function ImageViewer({ item, onClose }: { item: Item | null; onClose: () => void }) {
  const files = useFiles();
  const insets = useSafeAreaInsets();
  const thumb = useBlobUri(item?.blob_id ?? null, "thumb");
  const original = useBlobUri(item?.blob_id ?? null, "original");
  const uri = original ?? thumb;
  return (
    <Modal visible={!!item} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={styles.viewer}>
        {uri ? (
          <Image source={{ uri }} placeholder={thumb ? { uri: thumb } : undefined} style={StyleSheet.absoluteFill} contentFit="contain" transition={120} />
        ) : (
          <Spinner />
        )}
        <View style={[styles.viewerBar, { paddingTop: insets.top + 8 }]}>
          <IconButton icon="close" label="Close" onPress={onClose} color="#fff" size={22} />
          <View style={{ flex: 1 }} />
          {item ? (
            <>
              <IconButton icon="open" label="Open" onPress={() => void files.open(item.id)} color="#fff" size={21} />
              <IconButton
                icon={Platform.OS === "web" ? "download" : "share"}
                label={Platform.OS === "web" ? "Download" : "Save or share"}
                onPress={() => void files.save(item.id)}
                color="#fff"
                size={21}
              />
            </>
          ) : null}
        </View>
        {item?.text ? (
          <View style={[styles.viewerCaption, { paddingBottom: insets.bottom + 16 }]}>
            <AppText style={{ color: "#fff", textAlign: "center" }}>{item.text}</AppText>
          </View>
        ) : null}
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  viewer: { flex: 1, backgroundColor: "rgba(0,0,0,0.94)", alignItems: "center", justifyContent: "center" },
  viewerBar: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 8,
    paddingBottom: 8,
    backgroundColor: "rgba(0,0,0,0.35)",
  },
  viewerCaption: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: 24,
    paddingTop: 16,
    backgroundColor: "rgba(0,0,0,0.45)",
  },
});
