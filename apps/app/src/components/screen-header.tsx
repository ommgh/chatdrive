import type { ReactNode } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText, IconButton } from "@/components/ui";
import { goBack } from "@/hooks/use-navigation-helpers";
import { useIsWide, useTheme } from "@/hooks/use-theme";

export function ScreenHeader({
  title,
  subtitle,
  left,
  right,
  showBack,
  children,
}: {
  title?: string;
  subtitle?: ReactNode;
  left?: ReactNode;
  right?: ReactNode;
  /** Defaults to true on phones, false in the two-pane layout. */
  showBack?: boolean;
  children?: ReactNode;
}) {
  const t = useTheme();
  const wide = useIsWide();
  const insets = useSafeAreaInsets();
  const back = showBack ?? !wide;
  return (
    <View
      style={[
        styles.header,
        {
          paddingTop: insets.top + (Platform.OS === "web" ? 10 : 6),
          backgroundColor: "transparent",
          borderBottomColor: t.border,
          paddingLeft: back ? 6 : 16,
        },
      ]}
    >
      {back ? <IconButton icon="back" label="Back" onPress={goBack} size={22} color={t.text} /> : null}
      {left}
      <View style={styles.titleWrap}>
        {title ? (
          <AppText variant="title" numberOfLines={1} style={{ fontSize: 24, lineHeight: 30 }}>
            {title}
          </AppText>
        ) : null}
        {typeof subtitle === "string" ? (
          <AppText variant="label" tone="faint" numberOfLines={1} style={{ letterSpacing: 0.9 }}>
            {subtitle}
          </AppText>
        ) : (
          subtitle
        )}
        {children}
      </View>
      {right ? <View style={styles.right}>{right}</View> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingRight: 10,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    minHeight: 60,
  },
  titleWrap: { flex: 1, minWidth: 0, justifyContent: "center" },
  right: { flexDirection: "row", alignItems: "center", gap: 2 },
});
