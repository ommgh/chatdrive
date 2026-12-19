// Create or edit a chat (title, emoji, colour), plus the chat actions menu (rename, pin, delete).
import type { Chat, Id } from "@chatdrive/core";
import { useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";

import { ActionMenu, ConfirmDialog, Sheet, useToast, type MenuAnchor } from "@/components/overlay";
import { AppText, Button, ChatAvatar, Field, Touchable } from "@/components/ui";
import { ChatColors, ChatEmojis, Radius, Spacing } from "@/constants/theme";
import { goBack } from "@/hooks/use-navigation-helpers";
import { useTheme } from "@/hooks/use-theme";
import { useClient } from "@/lib/context";

function randomColor(): string {
  return ChatColors[Math.floor(Math.random() * ChatColors.length)]!;
}

export function ChatEditorSheet({
  visible,
  onClose,
  chat,
  onCreated,
}: {
  visible: boolean;
  onClose: () => void;
  /** Edit this chat; omit to create a new one. */
  chat?: Pick<Chat, "id" | "title" | "emoji" | "color"> | null;
  onCreated?: (chat: Chat) => void;
}) {
  const t = useTheme();
  const client = useClient();
  const toast = useToast();
  const [title, setTitle] = useState("");
  const [emoji, setEmoji] = useState<string | null>(null);
  const [color, setColor] = useState<string>(ChatColors[0]);
  const [saving, setSaving] = useState(false);

  // Reset the form each time the sheet opens (for a new chat, or a different chat).
  const openFor = visible ? (chat?.id ?? "new") : null;
  const [prevOpenFor, setPrevOpenFor] = useState<string | null>(null);
  if (openFor !== prevOpenFor) {
    setPrevOpenFor(openFor);
    if (openFor !== null) {
      setTitle(chat?.title ?? "");
      setEmoji(chat ? chat.emoji : "📁");
      setColor(chat?.color ?? randomColor());
      setSaving(false);
    }
  }

  const valid = title.trim().length > 0;

  async function save() {
    if (!valid || saving) return;
    setSaving(true);
    try {
      if (chat) {
        await client.updateChat(chat.id, { title: title.trim(), emoji, color });
        onClose();
      } else {
        const created = await client.createChat({ title: title.trim(), emoji, color });
        onClose();
        onCreated?.(created);
      }
    } catch (e) {
      setSaving(false);
      toast.show(e instanceof Error ? e.message : "Couldn't save the chat", { tone: "danger" });
    }
  }

  return (
    <Sheet visible={visible} onClose={onClose} title={chat ? "Edit chat" : "New chat"}>
      <View style={{ paddingHorizontal: Spacing.xl, gap: Spacing.lg }}>
        <View style={styles.previewRow}>
          <ChatAvatar emoji={emoji} color={color} title={title || "?"} size={52} />
          <Field
            autoFocus={Platform.OS === "web"}
            value={title}
            onChangeText={setTitle}
            placeholder="Chat name, e.g. Recipes"
            maxLength={80}
            returnKeyType="done"
            onSubmitEditing={save}
            containerStyle={{ flex: 1 }}
            accessibilityLabel="Chat name"
          />
        </View>

        <View style={{ gap: Spacing.sm }}>
          <AppText variant="label" tone="faint">
            Emoji
          </AppText>
          <View style={styles.wrap}>
            <Touchable
              onPress={() => setEmoji(null)}
              accessibilityLabel="No emoji"
              style={[styles.emojiCell, { backgroundColor: emoji === null ? t.accentSoft : t.surfaceAlt, borderColor: emoji === null ? t.accent : "transparent" }]}
            >
              <AppText variant="smallStrong" tone="muted" style={{ fontFamily: "InstrumentSerif_400Regular", fontSize: 20 }}>
                Aa
              </AppText>
            </Touchable>
            {ChatEmojis.map((e) => (
              <Touchable
                key={e}
                onPress={() => setEmoji(e)}
                accessibilityLabel={`Emoji ${e}`}
                style={[styles.emojiCell, { backgroundColor: emoji === e ? t.accentSoft : t.surfaceAlt, borderColor: emoji === e ? t.accent : "transparent" }]}
              >
                <Text style={{ fontSize: 20 }}>{e}</Text>
              </Touchable>
            ))}
          </View>
        </View>

        <View style={{ gap: Spacing.sm }}>
          <AppText variant="label" tone="faint">
            Colour
          </AppText>
          <View style={styles.wrap}>
            {ChatColors.map((c) => (
              <Touchable
                key={c}
                onPress={() => setColor(c)}
                accessibilityLabel={`Colour ${c}`}
                hoverStyle={{ opacity: 0.85 }}
                style={[styles.colorCell, { borderColor: color === c ? t.text : "transparent" }]}
              >
                <View style={[styles.colorDot, { backgroundColor: c }]} />
              </Touchable>
            ))}
          </View>
        </View>

        <Button title={chat ? "Save" : "Create chat"} onPress={save} disabled={!valid} loading={saving} />
      </View>
    </Sheet>
  );
}

/** Rename / pin / delete for a chat. Render it and control `menu` from a long-press or right-click. */
export function ChatActions({
  chat,
  menu,
  onCloseMenu,
  afterDelete,
}: {
  chat: Pick<Chat, "id" | "title" | "emoji" | "color" | "pinned"> | null;
  menu: { anchor: MenuAnchor | null } | null;
  onCloseMenu: () => void;
  /** e.g. leave the chat screen. Defaults to going back when the deleted chat is open. */
  afterDelete?: (id: Id) => void;
}) {
  const client = useClient();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // Keeps the last chat while the menu/sheets close (chat becomes null first).
  const [target, setTarget] = useState(chat);
  if (chat && chat !== target) setTarget(chat);

  return (
    <>
      <ActionMenu
        visible={!!menu && !!chat}
        anchor={menu?.anchor}
        onClose={onCloseMenu}
        title={chat?.title}
        actions={
          chat
            ? [
                { key: "edit", label: "Rename / edit", icon: "edit", onPress: () => setEditing(true) },
                {
                  key: "pin",
                  label: chat.pinned ? "Unpin" : "Pin to top",
                  icon: chat.pinned ? "unpin" : "pin",
                  onPress: () => void client.updateChat(chat.id, { pinned: !chat.pinned }),
                },
                { key: "delete", label: "Delete chat", icon: "trash", destructive: true, onPress: () => setConfirming(true) },
              ]
            : []
        }
      />
      <ChatEditorSheet visible={editing} onClose={() => setEditing(false)} chat={target} />
      <ConfirmDialog
        visible={confirming}
        onClose={() => setConfirming(false)}
        title={`Delete “${target?.title ?? ""}”?`}
        message="Everything in this chat is removed from all your devices."
        onConfirm={async () => {
          if (!target) return;
          await client.deleteChat(target.id);
          toast.show("Chat deleted", { icon: "trash" });
          if (afterDelete) afterDelete(target.id);
        }}
      />
    </>
  );
}

export function leaveIfOpen(openId: Id | undefined) {
  return (deleted: Id) => {
    if (openId === deleted) goBack();
  };
}

const styles = StyleSheet.create({
  previewRow: { flexDirection: "row", alignItems: "center", gap: Spacing.md },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  emojiCell: {
    width: 40,
    height: 40,
    borderRadius: Radius.sm,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1.5,
  },
  colorCell: { width: 36, height: 36, borderRadius: 18, borderWidth: 2, alignItems: "center", justifyContent: "center" },
  colorDot: { width: 26, height: 26, borderRadius: 13 },
});
