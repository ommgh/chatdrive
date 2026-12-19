// Message composer: multiline text, attachments tray, attach menu, paste (web), Enter to send (web).
import type { Id } from "@chatdrive/core";
import { Image } from "expo-image";
import { useEffect, useRef, useState } from "react";
import {
  Platform,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
  type TextInputInstance,
  type TextInputKeyPressEvent,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { fileIcon, fileSize } from "@/components/format";
import { Icon } from "@/components/icon";
import { ActionMenu, useToast, type MenuAction, type MenuAnchor } from "@/components/overlay";
import { AppText, IconButton, textStyles } from "@/components/ui";
import { anchorFromPress } from "@/components/web-events";
import { ChatMaxWidth, Radius } from "@/constants/theme";
import { localFileFromFile } from "@/hooks/use-drop-zone";
import { useTheme } from "@/hooks/use-theme";
import { useClient, useFiles, type FileSource, type LocalFile } from "@/lib/context";

export function Composer({
  chatId,
  attachments,
  setAttachments,
  onSent,
  autoFocus,
  placeholder = "Save something…",
  compact,
}: {
  chatId: Id | null;
  attachments: LocalFile[];
  setAttachments: (update: (prev: LocalFile[]) => LocalFile[]) => void;
  onSent?: () => void;
  autoFocus?: boolean;
  placeholder?: string;
  /** No safe-area padding (quick send window). */
  compact?: boolean;
}) {
  const t = useTheme();
  const client = useClient();
  const files = useFiles();
  const toast = useToast();
  const insets = useSafeAreaInsets();
  const [text, setText] = useState("");
  const [height, setHeight] = useState(22);
  const [menu, setMenu] = useState<{ anchor: MenuAnchor | null } | null>(null);
  const [sending, setSending] = useState(false);
  const [focused, setFocused] = useState(false);
  const inputRef = useRef<TextInputInstance>(null);

  const canSend = !!chatId && !sending && (text.trim().length > 0 || attachments.length > 0);

  // Web/desktop: paste images and files from the clipboard.
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const el = inputRef.current as unknown as HTMLElement | null;
    if (!el || typeof el.addEventListener !== "function") return;
    const onPaste = (e: ClipboardEvent) => {
      const list = Array.from(e.clipboardData?.files ?? []);
      if (!list.length) return;
      e.preventDefault();
      setAttachments((prev) => [...prev, ...list.map(localFileFromFile)]);
    };
    el.addEventListener("paste", onPaste);
    return () => el.removeEventListener("paste", onPaste);
  }, [setAttachments]);

  async function send() {
    if (!canSend || !chatId) return;
    const body = text.trim();
    const toSend = attachments;
    setSending(true);
    setText("");
    setHeight(22);
    setAttachments(() => []);
    try {
      if (toSend.length) await files.send(chatId, toSend, body || undefined);
      else await client.sendText(chatId, body);
      onSent?.();
    } catch (e) {
      setText(body);
      setAttachments(() => toSend);
      toast.show(e instanceof Error ? e.message : "Couldn't send", { tone: "danger" });
    } finally {
      setSending(false);
      inputRef.current?.focus();
    }
  }

  async function pick(source: FileSource) {
    try {
      const picked = await files.pick(source);
      if (picked.length) setAttachments((prev) => [...prev, ...picked]);
    } catch (e) {
      toast.show(e instanceof Error ? e.message : "Couldn't open the picker", { tone: "danger" });
    }
  }

  function onKeyPress(e: TextInputKeyPressEvent) {
    if (Platform.OS !== "web") return;
    const ne = e.nativeEvent as { key: string; shiftKey?: boolean; isComposing?: boolean };
    if (ne.key === "Enter" && !ne.shiftKey && !ne.isComposing) {
      e.preventDefault();
      void send();
    }
  }

  const actions: MenuAction[] = [
    { key: "library", label: "Photos & videos", icon: "photo", onPress: () => void pick("library") },
    ...(Platform.OS !== "web" ? [{ key: "camera", label: "Camera", icon: "camera" as const, onPress: () => void pick("camera") }] : []),
    { key: "documents", label: "Files", icon: "file", onPress: () => void pick("documents") },
  ];

  return (
    <View style={[styles.wrap, { paddingBottom: compact ? 10 : Math.max(insets.bottom, 12) }]}>
      <View
        style={[
          styles.card,
          { backgroundColor: t.surface, borderColor: focused ? t.accent + "66" : t.border, shadowColor: "#7A45F0", shadowOpacity: t.scheme === "dark" ? 0.3 : focused ? 0.16 : 0.08 },
          Platform.OS === "web" && focused ? ({ boxShadow: `0 10px 36px ${t.glow}, 0 0 0 4px ${t.glow}` } as object) : null,
        ]}
      >
        {attachments.length ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tray} keyboardShouldPersistTaps="handled">
            {attachments.map((f, i) => (
              <AttachmentChip key={`${f.uri}-${i}`} file={f} onRemove={() => setAttachments((prev) => prev.filter((_, j) => j !== i))} />
            ))}
          </ScrollView>
        ) : null}
        <View style={styles.row}>
          <IconButton
            icon="attach"
            label="Attach"
            onPress={(e) => setMenu({ anchor: anchorFromPress(e) })}
            color={t.textMuted}
            size={21}
            disabled={!chatId}
          />
          <View style={styles.inputBox}>
            <TextInput
              ref={inputRef}
              value={text}
              onChangeText={setText}
              placeholder={attachments.length ? "Add a caption…" : placeholder}
              placeholderTextColor={t.textFaint}
              selectionColor={t.accent}
              multiline
              autoFocus={autoFocus}
              onKeyPress={onKeyPress}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              onContentSizeChange={(e) => setHeight(Math.min(160, Math.max(22, e.nativeEvent.contentSize.height)))}
              style={[
                textStyles.body,
                styles.input,
                { color: t.text },
                Platform.OS === "web" ? { height } : null,
              ]}
              accessibilityLabel="Message"
              submitBehavior="newline"
            />
          </View>
          <IconButton
            icon="send"
            label="Send"
            variant="filled"
            onPress={() => void send()}
            disabled={!canSend}
            size={19}
          />
        </View>
      </View>
      <AttachMenuWithAnchor menu={menu} onClose={() => setMenu(null)} actions={actions} />
    </View>
  );
}

function AttachMenuWithAnchor({
  menu,
  onClose,
  actions,
}: {
  menu: { anchor: MenuAnchor | null } | null;
  onClose: () => void;
  actions: MenuAction[];
}) {
  return <ActionMenu visible={!!menu} onClose={onClose} actions={actions} anchor={menu?.anchor} title="Attach" />;
}

function AttachmentChip({ file, onRemove }: { file: LocalFile; onRemove: () => void }) {
  const t = useTheme();
  const isImage = file.mime.startsWith("image/");
  return (
    <View style={[styles.chip, { backgroundColor: t.surfaceAlt, borderColor: t.border }]}>
      {isImage ? (
        <Image source={{ uri: file.uri }} style={styles.chipThumb} contentFit="cover" />
      ) : (
        <View style={[styles.chipThumb, { backgroundColor: t.accentSoft, alignItems: "center", justifyContent: "center" }]}>
          <Icon name={fileIcon(file.name, file.mime)} size={20} color={t.accent} />
        </View>
      )}
      <View style={{ maxWidth: 140 }}>
        <AppText variant="smallStrong" numberOfLines={1}>
          {file.name}
        </AppText>
        <AppText variant="caption" tone="faint">
          {fileSize(file.size)}
        </AppText>
      </View>
      <IconButton icon="close" label={`Remove ${file.name}`} onPress={onRemove} size={16} />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingTop: 6, paddingHorizontal: 12, width: "100%", maxWidth: ChatMaxWidth + 24, alignSelf: "center" },
  card: {
    borderRadius: 26,
    borderWidth: 1,
    padding: 5,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 8 },
    elevation: 3,
  },
  row: { flexDirection: "row", alignItems: "flex-end", gap: 4 },
  inputBox: {
    flex: 1,
    paddingHorizontal: 4,
    paddingVertical: Platform.OS === "ios" ? 9 : 7,
    minHeight: 38,
    justifyContent: "center",
  },
  input: { maxHeight: 160, padding: 0, margin: 0, textAlignVertical: "center" },
  tray: { gap: 8, padding: 4, paddingBottom: 8 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: 6,
    paddingVertical: 6,
    borderRadius: Radius.md,
    borderWidth: StyleSheet.hairlineWidth,
  },
  chipThumb: { width: 40, height: 40, borderRadius: 8 },
});
