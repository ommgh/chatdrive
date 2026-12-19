import type { SyncStatus } from "@chatdrive/core";
import { StyleSheet, View } from "react-native";

import { Icon, type IconName } from "@/components/icon";
import { AppText } from "@/components/ui";
import { useSyncStatus } from "@/hooks/use-sync-status";
import { useTheme } from "@/hooks/use-theme";

export function describeSync(s: SyncStatus): { label: string; icon: IconName; tone: "ok" | "busy" | "warn" | "error" } {
  if (s.state === "error") return { label: "Sync error", icon: "error", tone: "error" };
  if (s.state === "offline") return { label: s.pending ? `Offline · ${s.pending} waiting` : "Offline", icon: "cloudOff", tone: "warn" };
  if (s.initialSync) return { label: "Syncing everything…", icon: "sync", tone: "busy" };
  if (s.state === "syncing" || s.pending > 0) return { label: s.pending ? `Syncing ${s.pending}…` : "Syncing…", icon: "sync", tone: "busy" };
  return { label: "Synced", icon: "cloudDone", tone: "ok" };
}

export function SyncIndicator({ compact }: { compact?: boolean }) {
  const t = useTheme();
  const s = useSyncStatus();
  const d = describeSync(s);
  const color = { ok: t.textFaint, busy: t.accent, warn: t.warning, error: t.danger }[d.tone];
  return (
    <View style={styles.row} accessibilityLabel={d.label} accessibilityRole="text">
      <Icon name={d.icon} size={15} color={color} />
      {!compact ? (
        <AppText variant="caption" style={{ color }} numberOfLines={1}>
          {d.label}
        </AppText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 4 },
});
