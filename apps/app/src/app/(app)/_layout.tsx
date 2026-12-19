import { router, Stack, usePathname } from "expo-router";
import { useContext, useEffect } from "react";
import { StyleSheet, View } from "react-native";

import { ChatListPane } from "@/components/chat-list";
import { Spinner } from "@/components/ui";
import { SidebarWidth } from "@/constants/theme";
import { useIsWide, useTheme } from "@/hooks/use-theme";
import { ClientContext, useShareIntent } from "@/lib/context";

/**
 * Signed-in shell. Phones: a stack (chat list → chat). Wide screens: the chat list stays on the
 * left and the stack fills the right pane, like a desktop mail/chat client. The element tree is
 * the same in both modes so resizing the window never remounts the stack.
 */
export default function AppLayout() {
  const t = useTheme();
  const wide = useIsWide();
  const client = useContext(ClientContext);
  const share = useShareIntent();
  const pathname = usePathname();

  // Something was shared into the app: ask which chat it goes to.
  useEffect(() => {
    if (client && share.pending && pathname !== "/share") router.push("/share");
  }, [client, share.pending, pathname]);

  if (!client) {
    return (
      <View style={[styles.center, { backgroundColor: t.background }]}>
        <Spinner />
      </View>
    );
  }

  return (
    <View style={[styles.row, { backgroundColor: t.background }]}>
      {wide ? (
        <View style={[styles.sidebar, { borderRightColor: t.border }]}>
          <ChatListPane />
        </View>
      ) : null}
      <View style={styles.main}>
        <Stack
          screenOptions={{
            headerShown: false,
            animation: wide ? "none" : "default",
            contentStyle: { backgroundColor: t.canvas },
          }}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  row: { flex: 1, flexDirection: "row" },
  sidebar: { width: SidebarWidth, borderRightWidth: StyleSheet.hairlineWidth },
  main: { flex: 1, minWidth: 0 },
});
