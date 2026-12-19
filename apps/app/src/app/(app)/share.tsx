// Share target: something was shared into the app; pick the chat it goes to.
import { router } from "expo-router";
import { Image } from "expo-image";
import { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";

import { ChatPickerList } from "@/components/chat-picker";
import { fileIcon, fileSize, hostOf } from "@/components/format";
import { Icon } from "@/components/icon";
import { useToast } from "@/components/overlay";
import { ScreenHeader } from "@/components/screen-header";
import { AppText, EmptyState, IconButton, Spinner } from "@/components/ui";
import { Radius, Spacing } from "@/constants/theme";
import { useTheme } from "@/hooks/use-theme";
import { useClient, useFiles, useShareIntent, type SharedPayload } from "@/lib/context";

async function sendShared(
  client: ReturnType<typeof useClient>,
  files: ReturnType<typeof useFiles>,
  chatId: string,
  p: SharedPayload,
) {
  const text = p.text?.trim() ?? "";
  const url = p.url?.trim() ?? "";
  // A bare URL becomes a link item (with a preview); extra text is kept as its own note.
  if (url && !text.includes(url)) await client.sendText(chatId, url);
  if (text && text !== url) {
    if (p.files.length) await files.send(chatId, p.files, text);
    else await client.sendText(chatId, text);
  } else if (p.files.length) {
    await files.send(chatId, p.files);
  }
}

export default function ShareScreen() {
  const t = useTheme();
  const share = useShareIntent();
  const client = useClient();
  const files = useFiles();
  const toast = useToast();
  const [sending, setSending] = useState(false);
  const p = share.pending;

  function cancel() {
    share.clear();
    if (router.canGoBack()) router.back();
    else router.replace("/");
  }

  if (!p) {
    return (
      <View style={{ flex: 1, backgroundColor: t.background }}>
        <ScreenHeader title="Share" />
        <EmptyState icon="share" title="Nothing to share" message="Share something from another app to save it here." />
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: t.background }}>
      <ScreenHeader title="Save to…" showBack={false} right={<IconButton icon="close" label="Cancel" onPress={cancel} color={t.text} />} />
      <View style={[styles.preview, { backgroundColor: t.surfaceAlt }]}>
        <ScrollView style={{ maxHeight: 160 }} contentContainerStyle={{ gap: 8 }}>
          {p.url ? (
            <View style={styles.previewRow}>
              <Icon name="link" size={18} color={t.accent} />
              <View style={{ flex: 1 }}>
                <AppText variant="bodyStrong" numberOfLines={1}>
                  {hostOf(p.url)}
                </AppText>
                <AppText variant="small" tone="muted" numberOfLines={1}>
                  {p.url}
                </AppText>
              </View>
            </View>
          ) : null}
          {p.text && p.text !== p.url ? (
            <AppText numberOfLines={4} style={{ paddingHorizontal: 2 }}>
              {p.text}
            </AppText>
          ) : null}
          {p.files.length ? (
            <ScrollView horizontal contentContainerStyle={{ gap: 8 }} showsHorizontalScrollIndicator={false}>
              {p.files.map((f, i) => (
                <View key={i} style={[styles.file, { backgroundColor: t.surface }]}>
                  {f.mime.startsWith("image/") ? (
                    <Image source={{ uri: f.uri }} style={styles.fileThumb} contentFit="cover" />
                  ) : (
                    <View style={[styles.fileThumb, { backgroundColor: t.accentSoft, alignItems: "center", justifyContent: "center" }]}>
                      <Icon name={fileIcon(f.name, f.mime)} size={20} color={t.accent} />
                    </View>
                  )}
                  <View style={{ maxWidth: 130 }}>
                    <AppText variant="smallStrong" numberOfLines={1}>
                      {f.name}
                    </AppText>
                    <AppText variant="caption" tone="faint">
                      {fileSize(f.size)}
                    </AppText>
                  </View>
                </View>
              ))}
            </ScrollView>
          ) : null}
        </ScrollView>
      </View>
      <View style={{ flex: 1, paddingHorizontal: Spacing.lg, paddingTop: Spacing.sm }}>
        {sending ? (
          <Spinner style={{ marginTop: 32 }} />
        ) : (
          <ChatPickerList
            onPick={async (chat) => {
              setSending(true);
              try {
                await sendShared(client, files, chat.id, p);
                share.clear();
                toast.show(`Saved to ${chat.title}`);
                router.replace({ pathname: "/chat/[id]", params: { id: chat.id } });
              } catch (e) {
                setSending(false);
                toast.show(e instanceof Error ? e.message : "Couldn't save", { tone: "danger" });
              }
            }}
          />
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  preview: { margin: Spacing.lg, marginBottom: Spacing.sm, padding: Spacing.md, borderRadius: Radius.lg },
  previewRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  file: { flexDirection: "row", alignItems: "center", gap: 8, padding: 6, paddingRight: 10, borderRadius: Radius.md },
  fileThumb: { width: 40, height: 40, borderRadius: 8 },
});
