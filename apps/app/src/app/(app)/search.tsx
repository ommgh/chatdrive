import type { ItemKind, SearchResult } from "@chatdrive/core";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { FlatList, Platform, ScrollView, StyleSheet, Text, View } from "react-native";

import { itemFilename, kindIcon, linkMeta, relativeTime, snippetParts } from "@/components/format";
import { Icon } from "@/components/icon";
import { ScreenHeader } from "@/components/screen-header";
import { AppText, ChatAvatar, Chip, EmptyState, Field, Glow, Spinner, textStyles, Touchable } from "@/components/ui";
import { Radius, Spacing, Fonts } from "@/constants/theme";
import { useChat } from "@/hooks/use-chats";
import { useOpen } from "@/hooks/use-navigation-helpers";
import { useSearch } from "@/hooks/use-search";
import { useTheme } from "@/hooks/use-theme";

const FILTERS: { key: string; label: string; kinds: ItemKind[] | null }[] = [
  { key: "all", label: "All", kinds: null },
  { key: "links", label: "Links", kinds: ["link"] },
  { key: "photos", label: "Photos", kinds: ["image"] },
  { key: "videos", label: "Videos", kinds: ["video"] },
  { key: "files", label: "Files", kinds: ["file", "audio"] },
];

export default function SearchScreen() {
  const t = useTheme();
  const open = useOpen();
  const params = useLocalSearchParams<{ chat?: string; q?: string }>();
  const [query, setQuery] = useState(params.q ?? "");
  const [filter, setFilter] = useState("all");
  const kinds = FILTERS.find((f) => f.key === filter)?.kinds ?? null;
  const { chat: scope } = useChat(params.chat);
  const { results: shown, loading, query: q } = useSearch(query, kinds, scope?.id);

  return (
    <View style={{ flex: 1, backgroundColor: t.background }}>
      <Glow height={300} strength={0.7} />
      <ScreenHeader title="Search" />
      <View style={styles.controls}>
        <Field
          icon="search"
          value={query}
          onChangeText={setQuery}
          placeholder={scope ? `Search in ${scope.title}` : "Search all chats"}
          autoFocus
          autoCorrect={false}
          returnKeyType="search"
          clearButtonMode="while-editing"
          accessibilityLabel="Search"
        />
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
          {scope ? (
            <Chip icon="close" label={`In ${scope.title}`} selected onPress={() => router.setParams({ chat: undefined })} />
          ) : null}
          {FILTERS.map((f) => (
            <Chip key={f.key} label={f.label} selected={filter === f.key} onPress={() => setFilter(f.key)} />
          ))}
        </ScrollView>
      </View>
      {!q ? (
        <EmptyState icon="search" title="Find anything again" message="Search text, link titles and file names across every chat." />
      ) : loading && shown.length === 0 ? (
        <Spinner style={{ marginTop: 32 }} />
      ) : shown.length === 0 ? (
        <EmptyState icon="search" title="No results" message={`Nothing matches “${q}”${kinds ? " with this filter" : ""}.`} />
      ) : (
        <FlatList
          data={shown}
          keyExtractor={(r) => r.item.id}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: Spacing.sm, paddingBottom: 40 }}
          renderItem={({ item: r }) => <ResultRow result={r} onPress={() => open.chat(r.chat.id, r.item.id)} />}
        />
      )}
    </View>
  );
}

function ResultRow({ result, onPress }: { result: SearchResult; onPress: () => void }) {
  const t = useTheme();
  const { item, chat } = result;
  const fallback =
    item.kind === "link" ? (linkMeta(item)?.title ?? linkMeta(item)?.url ?? "") : item.kind === "text" ? (item.text ?? "") : itemFilename(item);
  const parts = snippetParts(result.snippet || fallback);
  return (
    <Touchable onPress={onPress} style={styles.row} accessibilityRole="button">
      <ChatAvatar emoji={chat.emoji} color={chat.color} title={chat.title} size={36} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={styles.rowTop}>
          <Icon name={kindIcon(item.kind)} size={13} color={t.accent} />
          <AppText variant="smallStrong" tone="muted" numberOfLines={1} style={{ flexShrink: 1 }}>
            {chat.title}
          </AppText>
          <View style={{ flex: 1 }} />
          <AppText variant="label" tone="faint" style={{ letterSpacing: 0.6 }}>
            {relativeTime(item.created_at)}
          </AppText>
        </View>
        <Text style={[textStyles.body, { color: t.text }]} numberOfLines={Platform.OS === "web" ? 3 : 2}>
          {parts.map((p, i) =>
            p.match ? (
              <Text key={i} style={{ backgroundColor: t.highlight, fontFamily: Fonts.sansSemiBold, borderRadius: 3 }}>
                {p.text}
              </Text>
            ) : (
              <Text key={i}>{p.text}</Text>
            ),
          )}
        </Text>
      </View>
    </Touchable>
  );
}

const styles = StyleSheet.create({
  controls: { paddingHorizontal: Spacing.lg, paddingTop: Spacing.md, gap: Spacing.md },
  chips: { gap: 8, paddingBottom: Spacing.sm },
  row: { flexDirection: "row", gap: Spacing.md, padding: Spacing.md, borderRadius: Radius.lg, alignItems: "flex-start" },
  rowTop: { flexDirection: "row", alignItems: "center", gap: 6 },
});
