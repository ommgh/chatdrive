// Small building blocks shared by every screen.
import { Image } from "expo-image";
import { LinearGradient } from "expo-linear-gradient";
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

/**
 * display/title: editorial serif (screen titles, heroes). heading..caption: Inter.
 * label: tiny uppercase Geist Mono, for section labels and metadata ("SYNCED · 3 CHATS").
 */
type TextVariant =
  | "display"
  | "title"
  | "heading"
  | "body"
  | "bodyStrong"
  | "small"
  | "smallStrong"
  | "caption"
  | "label"
  | "mono";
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
  display: { fontFamily: Fonts.display, fontSize: 44, lineHeight: 48, letterSpacing: -0.9 },
  title: { fontFamily: Fonts.display, fontSize: 32, lineHeight: 38, letterSpacing: -0.5 },
  heading: { fontFamily: Fonts.sansSemiBold, fontSize: 17, lineHeight: 22, letterSpacing: -0.25 },
  body: { fontFamily: Fonts.sans, fontSize: 15, lineHeight: 22, letterSpacing: -0.1 },
  bodyStrong: { fontFamily: Fonts.sansSemiBold, fontSize: 15, lineHeight: 22, letterSpacing: -0.15 },
  small: { fontFamily: Fonts.sans, fontSize: 13, lineHeight: 18 },
  smallStrong: { fontFamily: Fonts.sansMedium, fontSize: 13, lineHeight: 18 },
  caption: { fontFamily: Fonts.sansMedium, fontSize: 11.5, lineHeight: 15 },
  label: { fontFamily: Fonts.monoMedium, fontSize: 10.5, lineHeight: 14, letterSpacing: 1.2, textTransform: "uppercase" },
  mono: { fontFamily: Fonts.mono, fontSize: 13, lineHeight: 18 },
});

// ---------------------------------------------------------------------------
// Brand
// ---------------------------------------------------------------------------

/** Violet → indigo fill (primary buttons, send, app badge). */
export function BrandGradient({ style, children, angle = "diagonal" }: { style?: StyleProp<ViewStyle>; children?: ReactNode; angle?: "diagonal" | "vertical" }) {
  const t = useTheme();
  return (
    <LinearGradient
      colors={t.gradient}
      start={angle === "vertical" ? { x: 0.5, y: 0 } : { x: 0, y: 0 }}
      end={angle === "vertical" ? { x: 0.5, y: 1 } : { x: 1, y: 1 }}
      style={style}
    >
      {children}
    </LinearGradient>
  );
}

/** Soft violet haze that fades out from one edge; put it absolutely behind hero content. */
export function Glow({
  height = 320,
  style,
  strength = 1,
  from = "top",
}: {
  height?: number;
  style?: StyleProp<ViewStyle>;
  strength?: number;
  from?: "top" | "bottom";
}) {
  const t = useTheme();
  const a = t.scheme === "dark" ? 0.34 * strength : 0.2 * strength;
  const stops = [`rgba(138, 68, 242, ${a})`, `rgba(122, 90, 244, ${a * 0.4})`, "rgba(138, 68, 242, 0)"] as const;
  return (
    <LinearGradient
      pointerEvents="none"
      colors={from === "top" ? stops : ([stops[2], stops[1], stops[0]] as const)}
      locations={from === "top" ? [0, 0.45, 1] : [0, 0.55, 1]}
      style={[{ position: "absolute", left: 0, right: 0, height }, from === "top" ? { top: 0 } : { bottom: 0 }, style]}
    />
  );
}

const MARK = {
  white: require("../../assets/images/mark-white.png"),
  violet: require("../../assets/images/mark-violet.png"),
};

/** The Chat Drive mark (a folder that is also a chat bubble). */
export function BrandMark({ size = 24, tone = "violet" }: { size?: number; tone?: "violet" | "white" }) {
  return <Image source={MARK[tone]} style={{ width: size, height: size * 0.8667 }} contentFit="contain" accessibilityIgnoresInvertColors />;
}

/** The app icon: the mark on a glowing violet squircle. */
export function AppBadge({ size = 56 }: { size?: number }) {
  const t = useTheme();
  return (
    <View
      style={{
        borderRadius: size * 0.3,
        shadowColor: "#7A45F0",
        shadowOpacity: t.scheme === "dark" ? 0.5 : 0.35,
        shadowRadius: size * 0.4,
        shadowOffset: { width: 0, height: size * 0.16 },
        elevation: 8,
      }}
    >
      <BrandGradient style={{ width: size, height: size, borderRadius: size * 0.3, alignItems: "center", justifyContent: "center", overflow: "hidden" }}>
        <BrandMark size={size * 0.56} tone="white" />
      </BrandGradient>
    </View>
  );
}

/** Small uppercase mono label with a dot, e.g. "• EVERYTHING YOU SEND YOURSELF". */
export function Eyebrow({ children, tone = "muted", style }: { children: ReactNode; tone?: TextTone; style?: StyleProp<ViewStyle> }) {
  const t = useTheme();
  return (
    <View style={[{ flexDirection: "row", alignItems: "center", gap: 8 }, style]}>
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: tone === "onAccent" ? t.onAccent : t.accent }} />
      <AppText variant="label" tone={tone}>
        {children}
      </AppText>
    </View>
  );
}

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
  const dim = size + 18;
  const fg = color ?? (variant === "filled" ? (disabled ? t.textFaint : t.onAccent) : t.textMuted);
  const shape: ViewStyle = { width: dim, height: dim, borderRadius: dim / 2, alignItems: "center", justifyContent: "center", overflow: "hidden" };
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      disabled={disabled}
      hoverStyle={variant === "filled" ? { opacity: 0.88 } : { backgroundColor: t.surfaceAlt }}
      style={[shape, { backgroundColor: variant === "soft" ? t.surfaceAlt : variant === "filled" && disabled ? t.surfaceAlt : "transparent" }, style]}
      {...(Platform.OS === "web" ? ({ title: label } as object) : null)}
    >
      {variant === "filled" && !disabled ? <BrandGradient style={StyleSheet.absoluteFill} /> : null}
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
    primary: { bg: "transparent", fg: t.onAccent, hover: { opacity: 0.9 } as ViewStyle, border: "transparent" },
    secondary: { bg: t.surface, fg: t.text, hover: { backgroundColor: t.surfaceAlt } as ViewStyle, border: t.border },
    danger: { bg: t.dangerSoft, fg: t.danger, hover: { opacity: 0.85 } as ViewStyle, border: "transparent" },
    ghost: { bg: "transparent", fg: t.accent, hover: { backgroundColor: t.accentSoft } as ViewStyle, border: "transparent" },
  }[variant];
  const off = disabled || loading;
  const primary = variant === "primary";
  return (
    <Touchable
      accessibilityRole="button"
      onPress={onPress}
      disabled={off}
      hoverStyle={palette.hover}
      style={[
        styles.button,
        { backgroundColor: palette.bg, borderColor: palette.border, opacity: disabled ? 0.5 : 1 },
        primary && { shadowColor: "#7A45F0", shadowOpacity: t.scheme === "dark" ? 0.45 : 0.3, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 3 },
        style,
      ]}
    >
      {primary ? <BrandGradient style={[StyleSheet.absoluteFill, { borderRadius: Radius.pill }]} /> : null}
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
  const fg = selected ? t.onInk : t.textMuted;
  return (
    <Touchable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      hoverStyle={selected ? { opacity: 0.88 } : { backgroundColor: t.surfaceAlt }}
      style={[styles.chip, { backgroundColor: selected ? t.ink : t.surface, borderColor: selected ? t.ink : t.border }]}
    >
      {icon ? <Icon name={icon} size={14} color={selected ? t.onInk : t.accent} /> : null}
      <Text style={[textStyles.smallStrong, { color: fg }]}>{label}</Text>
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
          { backgroundColor: t.surface, borderColor: focused ? t.accent : t.border },
          focused && Platform.OS === "web" && ({ boxShadow: `0 0 0 4px ${t.glow}` } as ViewStyle),
          containerStyle,
        ]}
      >
        {icon ? <Icon name={icon} size={18} color={focused ? t.accent : t.textFaint} /> : null}
        <TextInput
          ref={ref}
          placeholderTextColor={t.textFaint}
          selectionColor={t.accent}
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
        borderRadius: size * 0.34,
        backgroundColor: bg + (t.scheme === "dark" ? "33" : "1F"),
        alignItems: "center",
        justifyContent: "center",
        borderWidth: 1,
        borderColor: bg + (t.scheme === "dark" ? "55" : "33"),
      }}
    >
      {emoji ? (
        <Text style={{ fontSize: size * 0.46, lineHeight: size * 0.6 }}>{emoji}</Text>
      ) : (
        <Text style={{ fontFamily: Fonts.display, fontSize: size * 0.56, lineHeight: size * 0.7, color: bg }}>
          {(title.trim()[0] ?? "?").toUpperCase()}
        </Text>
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
      <View style={[styles.emptyIcon, { backgroundColor: t.surface, borderColor: t.border, shadowColor: "#7A45F0" }]}>
        <View style={[StyleSheet.absoluteFill, { borderRadius: 24, backgroundColor: t.accentSoft, opacity: 0.6 }]} />
        <Icon name={icon} size={28} color={t.accent} />
      </View>
      <AppText variant="title" style={{ textAlign: "center" }}>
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

/** Rounded card on `surface` with a hairline border; the default container for grouped content. */
export function Card({ children, style }: { children?: ReactNode; style?: StyleProp<ViewStyle> }) {
  const t = useTheme();
  return <View style={[styles.card, { backgroundColor: t.surface, borderColor: t.border }, style]}>{children}</View>;
}

const styles = StyleSheet.create({
  button: {
    height: 46,
    borderRadius: Radius.pill,
    borderWidth: 1,
    paddingHorizontal: Spacing.xl,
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
    paddingHorizontal: 13,
    borderRadius: Radius.pill,
    borderWidth: 1,
  },
  field: {
    flexDirection: "row",
    alignItems: "center",
    gap: Spacing.sm,
    minHeight: 46,
    borderRadius: Radius.md,
    paddingHorizontal: 14,
    borderWidth: 1,
  },
  fieldInput: {
    flex: 1,
    paddingVertical: 11,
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
    width: 68,
    height: 68,
    borderRadius: 24,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: Spacing.sm,
    shadowOpacity: 0.18,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 10 },
    elevation: 2,
  },
  card: {
    borderRadius: Radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
});
