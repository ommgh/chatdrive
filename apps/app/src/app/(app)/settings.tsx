import Constants from "expo-constants";
import { useState, type ReactNode } from "react";
import { Platform, ScrollView, StyleSheet, View } from "react-native";

import { relativeTime } from "@/components/format";
import { Icon, type IconName } from "@/components/icon";
import { ConfirmDialog, useToast } from "@/components/overlay";
import { ScreenHeader } from "@/components/screen-header";
import { describeSync } from "@/components/sync-indicator";
import { AppText, Button, Divider } from "@/components/ui";
import { Radius, Spacing } from "@/constants/theme";
import { useSyncStatus } from "@/hooks/use-sync-status";
import { useTheme } from "@/hooks/use-theme";
import { useAuth, useClient, useFiles } from "@/lib/context";

export default function Settings() {
  const t = useTheme();
  const auth = useAuth();
  const client = useClient();
  const files = useFiles();
  const toast = useToast();
  const status = useSyncStatus();
  const sync = describeSync(status);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const failed = Object.values(files.uploads).filter((u) => u.status === "failed").length;
  const uploading = Object.values(files.uploads).filter((u) => u.status !== "done" && u.status !== "failed").length;

  return (
    <View style={{ flex: 1, backgroundColor: t.background }}>
      <ScreenHeader title="Settings" />
      <ScrollView contentContainerStyle={styles.scroll}>
        <Section title="Account">
          <Row icon="person" label={auth.user?.name || "Signed in"} value={auth.user?.email ?? ""} />
        </Section>

        <Section title="Sync">
          <Row icon={sync.icon} label="Status" value={sync.label} />
          <Divider style={styles.divider} />
          <Row icon="cloudDone" label="Live updates" value={status.connected ? "Connected" : "Not connected"} />
          <Divider style={styles.divider} />
          <Row icon="upload" label="Waiting to sync" value={status.pending ? `${status.pending} change${status.pending === 1 ? "" : "s"}` : "Nothing"} />
          <Divider style={styles.divider} />
          <Row
            icon="sync"
            label="Last synced"
            value={status.lastSyncedAt ? `${relativeTime(new Date(status.lastSyncedAt).toISOString())}` : "Never"}
          />
          {status.error ? (
            <>
              <Divider style={styles.divider} />
              <Row icon="error" label="Error" value={status.error} danger />
            </>
          ) : null}
          <View style={styles.actions}>
            <Button
              title="Sync now"
              icon="sync"
              variant="secondary"
              loading={syncing}
              onPress={async () => {
                setSyncing(true);
                try {
                  await client.syncNow();
                  toast.show("Up to date");
                } catch (e) {
                  toast.show(e instanceof Error ? e.message : "Sync failed", { tone: "danger" });
                } finally {
                  setSyncing(false);
                }
              }}
              style={{ flex: 1 }}
            />
          </View>
        </Section>

        <Section title="Uploads">
          <Row icon="upload" label="Uploading" value={uploading ? String(uploading) : "None"} />
          <Divider style={styles.divider} />
          <Row icon="error" label="Failed" value={failed ? String(failed) : "None"} danger={failed > 0} />
          {failed ? (
            <View style={styles.actions}>
              <Button title="Retry failed uploads" icon="retry" variant="secondary" onPress={() => files.retryUploads()} style={{ flex: 1 }} />
            </View>
          ) : null}
        </Section>

        <Button title="Sign out" icon="signOut" variant="secondary" onPress={() => setConfirmSignOut(true)} style={{ marginTop: Spacing.sm }} />
        <AppText variant="caption" tone="faint" style={{ textAlign: "center", marginTop: Spacing.lg }}>
          Chat Drive {Constants.expoConfig?.version ?? ""} · {Platform.OS}
        </AppText>
      </ScrollView>
      <ConfirmDialog
        visible={confirmSignOut}
        onClose={() => setConfirmSignOut(false)}
        title="Sign out?"
        message={
          status.pending
            ? `${status.pending} change${status.pending === 1 ? " hasn't" : "s haven't"} synced yet and will be lost on this device.`
            : "Your chats stay in your account. This device's copy is removed."
        }
        confirmLabel="Sign out"
        onConfirm={() => void auth.signOut()}
      />
    </View>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  const t = useTheme();
  return (
    <View style={{ gap: Spacing.sm }}>
      <AppText variant="smallStrong" tone="muted" style={{ paddingHorizontal: 4, textTransform: "uppercase", letterSpacing: 0.5 }}>
        {title}
      </AppText>
      <View style={[styles.card, { backgroundColor: t.surface, borderColor: t.border }]}>{children}</View>
    </View>
  );
}

function Row({ icon, label, value, danger }: { icon: IconName; label: string; value: string; danger?: boolean }) {
  const t = useTheme();
  return (
    <View style={styles.row}>
      <Icon name={icon} size={18} color={danger ? t.danger : t.textMuted} />
      <AppText style={{ flex: 1 }}>{label}</AppText>
      <AppText tone={danger ? "danger" : "muted"} numberOfLines={2} style={{ flexShrink: 1, textAlign: "right" }}>
        {value}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  scroll: { padding: Spacing.lg, gap: Spacing.xl, maxWidth: 640, width: "100%", alignSelf: "center", paddingBottom: 48 },
  card: { borderRadius: Radius.lg, borderWidth: StyleSheet.hairlineWidth, overflow: "hidden" },
  row: { flexDirection: "row", alignItems: "center", gap: Spacing.md, paddingHorizontal: Spacing.lg, paddingVertical: 13 },
  divider: { marginLeft: 46 },
  actions: { flexDirection: "row", padding: Spacing.md, paddingTop: Spacing.xs },
});
