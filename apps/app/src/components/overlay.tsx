// In-app overlays: sheets, action menus, confirmations and toasts. Never window.alert/confirm.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Animated,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Icon, type IconName } from "@/components/icon";
import { AppText, Button, Touchable } from "@/components/ui";
import { Radius, Spacing } from "@/constants/theme";
import { useIsWide, useTheme } from "@/hooks/use-theme";

// ---------------------------------------------------------------------------
// Sheet: bottom sheet on phones, centred dialog on wide screens.
// ---------------------------------------------------------------------------

export function Sheet({
  visible,
  onClose,
  title,
  children,
  maxWidth = 440,
  scrollable = true,
}: {
  visible: boolean;
  onClose: () => void;
  title?: string;
  children: ReactNode;
  maxWidth?: number;
  /** false when the content has its own list. */
  scrollable?: boolean;
}) {
  const t = useTheme();
  const wide = useIsWide();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={[styles.backdropWrap, wide ? styles.center : styles.bottom]}
      >
        <Pressable style={[StyleSheet.absoluteFill, { backgroundColor: t.overlay }]} onPress={onClose} accessibilityLabel="Close" />
        <View
          style={[
            styles.sheet,
            {
              backgroundColor: t.surface,
              borderColor: t.border,
              maxHeight: height * 0.88,
              shadowColor: t.shadow,
            },
            wide
              ? { width: "92%", maxWidth, borderRadius: Radius.xl }
              : { width: "100%", borderTopLeftRadius: Radius.xl, borderTopRightRadius: Radius.xl, paddingBottom: insets.bottom + Spacing.md },
          ]}
        >
          {!wide ? <View style={[styles.grabber, { backgroundColor: t.border }]} /> : null}
          {title ? (
            <AppText variant="title" style={styles.sheetTitle}>
              {title}
            </AppText>
          ) : null}
          {scrollable ? (
            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: Spacing.sm }} bounces={false}>
              {children}
            </ScrollView>
          ) : (
            <View style={{ paddingBottom: Spacing.sm, flexShrink: 1 }}>{children}</View>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// ActionMenu: a list of actions. With an anchor (right-click position) on wide screens it pops up
// next to the cursor; otherwise it is a Sheet.
// ---------------------------------------------------------------------------

export interface MenuAction {
  key: string;
  label: string;
  icon: IconName;
  onPress: () => void;
  destructive?: boolean;
}

export interface MenuAnchor {
  x: number;
  y: number;
}

export function ActionMenu({
  visible,
  onClose,
  actions,
  anchor,
  title,
}: {
  visible: boolean;
  onClose: () => void;
  actions: MenuAction[];
  anchor?: MenuAnchor | null;
  title?: string;
}) {
  const t = useTheme();
  const wide = useIsWide();
  const { width, height } = useWindowDimensions();

  const rows = actions.map((a) => (
    <Touchable
      key={a.key}
      onPress={() => {
        onClose();
        a.onPress();
      }}
      style={styles.menuRow}
      accessibilityRole="menuitem"
    >
      <Icon name={a.icon} size={19} color={a.destructive ? t.danger : t.textMuted} />
      <AppText style={{ color: a.destructive ? t.danger : t.text }}>{a.label}</AppText>
    </Touchable>
  ));

  if (anchor && wide) {
    const menuW = 220;
    const menuH = actions.length * 44 + 12 + (title ? 30 : 0);
    const left = Math.min(anchor.x, width - menuW - 8);
    const top = anchor.y + menuH > height - 8 ? Math.max(8, anchor.y - menuH) : anchor.y;
    return (
      <Modal visible={visible} transparent animationType="none" onRequestClose={onClose}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close menu" />
        <View
          style={[
            styles.popover,
            { left, top, width: menuW, backgroundColor: t.surface, borderColor: t.border, shadowColor: t.shadow },
          ]}
          accessibilityRole="menu"
        >
          {title ? (
            <AppText variant="label" tone="faint" numberOfLines={1} style={{ paddingHorizontal: 12, paddingVertical: 8 }}>
              {title}
            </AppText>
          ) : null}
          {rows}
        </View>
      </Modal>
    );
  }

  return (
    <Sheet visible={visible} onClose={onClose} title={title}>
      <View style={{ paddingHorizontal: Spacing.sm }}>{rows}</View>
    </Sheet>
  );
}

// ---------------------------------------------------------------------------
// Confirm
// ---------------------------------------------------------------------------

export function ConfirmDialog({
  visible,
  title,
  message,
  confirmLabel = "Delete",
  destructive = true,
  onConfirm,
  onClose,
}: {
  visible: boolean;
  title: string;
  message?: string;
  confirmLabel?: string;
  destructive?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Sheet visible={visible} onClose={onClose} title={title} maxWidth={400}>
      <View style={{ paddingHorizontal: Spacing.xl, gap: Spacing.lg }}>
        {message ? <AppText tone="muted">{message}</AppText> : null}
        <View style={{ flexDirection: "row", gap: Spacing.sm, justifyContent: "flex-end" }}>
          <Button title="Cancel" variant="secondary" onPress={onClose} style={{ flex: 1 }} />
          <Button
            title={confirmLabel}
            variant={destructive ? "danger" : "primary"}
            onPress={() => {
              onClose();
              onConfirm();
            }}
            style={{ flex: 1 }}
          />
        </View>
      </View>
    </Sheet>
  );
}

// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------

interface ToastValue {
  show(message: string, opts?: { icon?: IconName; tone?: "default" | "danger" }): void;
}

const ToastContext = createContext<ToastValue>({ show: () => {} });

export function useToast(): ToastValue {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const [toast, setToast] = useState<{ message: string; icon?: IconName; tone?: "default" | "danger"; key: number } | null>(null);
  const [opacity] = useState(() => new Animated.Value(0));
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const show = useCallback<ToastValue["show"]>(
    (message, opts) => {
      if (timer.current) clearTimeout(timer.current);
      setToast({ message, icon: opts?.icon, tone: opts?.tone, key: Date.now() });
      Animated.timing(opacity, { toValue: 1, duration: 140, useNativeDriver: Platform.OS !== "web" }).start();
      timer.current = setTimeout(() => {
        Animated.timing(opacity, { toValue: 0, duration: 200, useNativeDriver: Platform.OS !== "web" }).start(() => setToast(null));
      }, 1800);
    },
    [opacity],
  );

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  return (
    <ToastContext.Provider value={{ show }}>
      {children}
      {toast ? (
        <Animated.View
          pointerEvents="none"
          style={[styles.toastWrap, { bottom: insets.bottom + 90, opacity }]}
        >
          <View style={[styles.toast, { backgroundColor: t.ink }]}>
            <Icon
              name={toast.icon ?? (toast.tone === "danger" ? "error" : "check")}
              size={16}
              color={toast.tone === "danger" ? t.danger : t.accent}
            />
            <AppText variant="smallStrong" style={{ color: t.onInk }}>
              {toast.message}
            </AppText>
          </View>
        </Animated.View>
      ) : null}
    </ToastContext.Provider>
  );
}

const styles = StyleSheet.create({
  backdropWrap: { flex: 1 },
  center: { alignItems: "center", justifyContent: "center" },
  bottom: { justifyContent: "flex-end" },
  sheet: {
    paddingTop: Spacing.md,
    borderWidth: StyleSheet.hairlineWidth,
    shadowOpacity: 1,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 8 },
    elevation: 12,
    overflow: "hidden",
  },
  grabber: { alignSelf: "center", width: 36, height: 4, borderRadius: 2, marginBottom: Spacing.sm },
  sheetTitle: { paddingHorizontal: Spacing.xl, paddingTop: Spacing.sm, paddingBottom: Spacing.md, fontSize: 28, lineHeight: 34 },
  menuRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: Spacing.md,
    height: 44,
    paddingHorizontal: Spacing.md,
    borderRadius: Radius.sm + 2,
  },
  popover: {
    position: "absolute",
    borderRadius: Radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 6,
    shadowOpacity: 1,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 6 },
    elevation: 10,
  },
  toastWrap: { position: "absolute", left: 0, right: 0, alignItems: "center" },
  toast: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 11,
    borderRadius: Radius.pill,
    shadowColor: "#000",
    shadowOpacity: 0.2,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 6,
  },
});
