// Small building blocks shared by every screen.
import { forwardRef, useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type GestureResponderEvent,
  type PressableProps,
  type StyleProp,
  type TextInputInstance,
  type TextInputProps,
  type TextProps,
  type TextStyle,
  type ViewStyle,
} from "react-native";

import { Icon, type IconName } from "@/components/icon";
import { Fonts, Radius, Spacing, type Palette } from "@/constants/theme";
import { useTheme } from "@/hooks/use-theme";

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

type TextVariant = "title" | "heading" | "body" | "bodyStrong" | "small" | "smallStrong" | "caption" | "mono";
type TextTone = "default" | "muted" | "faint" | "accent" | "danger" | "onAccent";

export function AppText({
  variant = "body",
  tone = "default",
  style,
  ...rest
}: TextProps & { variant?: TextVariant; tone?: TextTone }) {
  const t = useTheme();
  return <Text style={[{ color: toneColor(t, tone) }, textStyles[variant], style]} {...rest} />;
}

function toneColor(t: Palette, tone: TextTone): string {
  switch (tone) {
    case "muted":
      return t.textMuted;
    case "faint":
      return t.textFaint;
    case "accent":
      return t.accent;
    case "danger":
      return t.danger;
    case "onAccent":
      return t.onAccent;
    default:
      return t.text;
  }
}

export const textStyles = StyleSheet.create({
  title: { fontFamily: Fonts.sans, fontSize: 26, lineHeight: 32, fontWeight: "700", letterSpacing: -0.4 },
  heading: { fontFamily: Fonts.sans, fontSize: 18, lineHeight: 24, fontWeight: "600", letterSpacing: -0.2 },
  body: { fontFamily: Fonts.sans, fontSize: 15, lineHeight: 21 },
  bodyStrong: { fontFamily: Fonts.sans, fontSize: 15, lineHeight: 21, fontWeight: "600" },
  small: { fontFamily: Fonts.sans, fontSize: 13, lineHeight: 18 },
  smallStrong: { fontFamily: Fonts.sans, fontSize: 13, lineHeight: 18, fontWeight: "600" },
  caption: { fontFamily: Fonts.sans, fontSize: 11, lineHeight: 14, fontWeight: "500" },
  mono: { fontFamily: Fonts.mono, fontSize: 13, lineHeight: 18 },
});

// ---------------------------------------------------------------------------
// Pressables
// ---------------------------------------------------------------------------

/** Pressable with a hover/pressed background on web and a pressed fade on touch. */
export function Touchable({
  style,
  hoverStyle,
  children,
  ...rest
}: Omit<PressableProps, "style" | "children"> & {
  style?: StyleProp<ViewStyle>;
  hoverStyle?: StyleProp<ViewStyle>;
  children?: ReactNode;
}) {
  const t = useTheme();
  const [hovered, setHovered] = useState(false);
  return (
    <Pressable
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={({ pressed }) => [
        style,
        hovered && (hoverStyle ?? { backgroundColor: t.surfaceAlt }),
        pressed && { opacity: 0.7 },
        Platform.OS === "web" && ({ cursor: rest.disabled ? "default" : "pointer" } as ViewStyle),
      ]}
      {...rest}
    >
      {children}
    </Pressable>
  );
}

export function IconButton({
  icon,
  onPress,
  label,
  size = 20,
  color,
  variant = "plain",
  disabled,
  style,
}: {
  icon: IconName;
  onPress?: (e: GestureResponderEvent) => void;
  label: string;
  size?: number;
  color?: string;
  variant?: "plain" | "filled" | "soft";
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTheme();
  const bg = variant === "filled" ? (disabled ? t.surfaceAlt : t.accent) : variant === "soft" ? t.surfaceAlt : "transparent";
  const fg = color ?? (variant === "filled" ? (disabled ? t.textFaint : t.onAccent) : t.textMuted);
  const dim = size + 18;
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      disabled={disabled}
      hoverStyle={variant === "filled" ? { backgroundColor: t.accentPressed } : { backgroundColor: t.surfaceAlt }}
      style={[{ width: dim, height: dim, borderRadius: dim / 2, alignItems: "center", justifyContent: "center", backgroundColor: bg }, style]}
      {...(Platform.OS === "web" ? ({ title: label } as object) : null)}
    >
      <Icon name={icon} size={size} color={fg} />
    </Touchable>
  );
}

export function Button({
  title,
  onPress,
  variant = "primary",
  icon,
  loading,
  disabled,
  style,
}: {
  title: string;
  onPress?: () => void;
  variant?: "primary" | "secondary" | "danger" | "ghost";
  icon?: IconName;
  loading?: boolean;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTheme();
  const palette = {
    primary: { bg: t.accent, fg: t.onAccent, hover: t.accentPressed },
    secondary: { bg: t.surfaceAlt, fg: t.text, hover: t.border },
    danger: { bg: t.danger, fg: "#fff", hover: t.danger },
    ghost: { bg: "transparent", fg: t.accent, hover: t.surfaceAlt },
  }[variant];
  const off = disabled || loading;
  return (
    <Touchable
      accessibilityRole="button"
      onPress={onPress}
      disabled={off}
      hoverStyle={{ backgroundColor: palette.hover }}
      style={[
        styles.button,
        { backgroundColor: palette.bg, opacity: disabled ? 0.5 : 1 },
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator size="small" color={palette.fg} />
      ) : (
        <>
          {icon ? <Icon name={icon} size={18} color={palette.fg} /> : null}
          <Text style={[textStyles.bodyStrong, { color: palette.fg }]}>{title}</Text>
        </>
      )}
    </Touchable>
  );
}

export function Chip({
  label,
  selected,
  onPress,
  icon,
}: {
  label: string;
  selected?: boolean;
  onPress?: () => void;
  icon?: IconName;
}) {
  const t = useTheme();
  return (
    <Touchable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      hoverStyle={{ backgroundColor: selected ? t.accentPressed : t.border }}
      style={[
        styles.chip,
        { backgroundColor: selected ? t.accent : t.surfaceAlt },
      ]}
    >
      {icon ? <Icon name={icon} size={15} color={selected ? t.onAccent : t.textMuted} /> : null}
      <Text style={[textStyles.smallStrong, { color: selected ? t.onAccent : t.textMuted }]}>{label}</Text>
    </Touchable>
  );
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

export const Field = forwardRef<TextInputInstance, TextInputProps & { icon?: IconName; containerStyle?: StyleProp<ViewStyle> }>(
  function Field({ icon, containerStyle, style, ...rest }, ref) {
    const t = useTheme();
    const [focused, setFocused] = useState(false);
    return (
      <View
        style={[
          styles.field,
          { backgroundColor: t.surfaceAlt, borderColor: focused ? t.accent : "transparent" },
          containerStyle,
        ]}
      >
        {icon ? <Icon name={icon} size={18} color={t.textFaint} /> : null}
        <TextInput
          ref={ref}
          placeholderTextColor={t.textFaint}
          {...rest}
          onFocus={(e) => {
            setFocused(true);
            rest.onFocus?.(e);
          }}
          onBlur={(e) => {
            setFocused(false);
            rest.onBlur?.(e);
          }}
          style={[textStyles.body, styles.fieldInput, { color: t.text }, style as StyleProp<TextStyle>]}
        />
      </View>
    );
  },
);

// ---------------------------------------------------------------------------
// Avatar
// ---------------------------------------------------------------------------

export function ChatAvatar({
  emoji,
  color,
  title,
  size = 44,
}: {
  emoji: string | null;
  color: string | null;
  title: string;
  size?: number;
}) {
  const t = useTheme();
  const bg = color ?? t.accent;
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size * 0.32,
        backgroundColor: bg + (t.scheme === "dark" ? "40" : "24"),
        alignItems: "center",
        justifyContent: "center",
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: bg + "55",
      }}
    >
      {emoji ? (
        <Text style={{ fontSize: size * 0.48, lineHeight: size * 0.62 }}>{emoji}</Text>
      ) : (
        <Text style={{ fontSize: size * 0.42, fontWeight: "700", color: bg }}>{(title.trim()[0] ?? "?").toUpperCase()}</Text>
      )}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Misc
// ---------------------------------------------------------------------------

export function Divider({ style }: { style?: StyleProp<ViewStyle> }) {
  const t = useTheme();
  return <View style={[{ height: StyleSheet.hairlineWidth, backgroundColor: t.border }, style]} />;
}

export function Spinner({ style }: { style?: StyleProp<ViewStyle> }) {
  const t = useTheme();
  return <ActivityIndicator color={t.accent} style={style} />;
}

export function EmptyState({
  icon,
  title,
  message,
  children,
}: {
  icon: IconName;
  title: string;
  message?: string;
  children?: ReactNode;
}) {
  const t = useTheme();
  return (
    <View style={styles.empty}>
      <View style={[styles.emptyIcon, { backgroundColor: t.accentSoft }]}>
        <Icon name={icon} size={30} color={t.accent} />
      </View>
      <AppText variant="heading" style={{ textAlign: "center" }}>
        {title}
      </AppText>
      {message ? (
        <AppText tone="muted" style={{ textAlign: "center", maxWidth: 340 }}>
          {message}
        </AppText>
      ) : null}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  button: {
    height: 44,
    borderRadius: Radius.md,
    paddingHorizontal: Spacing.lg,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: Spacing.sm,
  },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 32,
    paddingHorizontal: 12,
    borderRadius: Radius.pill,
  },
  field: {
    flexDirection: "row",
    alignItems: "center",
    gap: Spacing.sm,
    minHeight: 44,
    borderRadius: Radius.md,
    paddingHorizontal: Spacing.md,
    borderWidth: 1.5,
  },
  fieldInput: {
    flex: 1,
    paddingVertical: 10,
    minWidth: 0,
  },
  empty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: Spacing.xl,
    gap: Spacing.md,
  },
  emptyIcon: {
    width: 64,
    height: 64,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: Spacing.xs,
  },
});
