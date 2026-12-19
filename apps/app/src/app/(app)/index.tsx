import { StyleSheet, View } from "react-native";

import { ChatListPane } from "@/components/chat-list";
import { Icon } from "@/components/icon";
import { AppText } from "@/components/ui";
import { useIsWide, useTheme } from "@/hooks/use-theme";

export default function Home() {
  const wide = useIsWide();
  // Phones: the list is the home screen. Wide: the list is the sidebar, so show a welcome pane.
  return wide ? <Welcome /> : <ChatListPane />;
}

function Welcome() {
  const t = useTheme();
  return (
    <View style={[styles.wrap, { backgroundColor: t.canvas }]}>
      <View style={[styles.badge, { backgroundColor: t.accentSoft }]}>
        <Icon name="chats" size={36} color={t.accent} />
      </View>
      <AppText variant="title">Your drive, as chats</AppText>
      <AppText tone="muted" style={styles.text}>
        Pick a chat on the left, or make a new one. Paste links and images, drop files, and they show up on your phone in a second.
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32, gap: 12 },
  badge: { width: 76, height: 76, borderRadius: 26, alignItems: "center", justifyContent: "center", marginBottom: 6 },
  text: { textAlign: "center", maxWidth: 420 },
});
