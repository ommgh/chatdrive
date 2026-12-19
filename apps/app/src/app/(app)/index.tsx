import { StyleSheet, View } from "react-native";

import { ChatListPane } from "@/components/chat-list";
import { AppBadge, AppText, Eyebrow, Glow } from "@/components/ui";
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
      <Glow height={520} strength={1.1} />
      <AppBadge size={84} />
      <Eyebrow style={{ marginTop: 18 }}>Everything you send yourself</Eyebrow>
      <AppText variant="display" style={{ textAlign: "center", fontSize: 54, lineHeight: 58 }}>
        {"Every note kept.\nNothing lost."}
      </AppText>
      <AppText tone="muted" style={styles.text}>
        Pick a chat on the left, or make a new one. Paste links and images, drop files, and they show up on your phone in a second.
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32, gap: 12 },
  text: { textAlign: "center", maxWidth: 420 },
});
