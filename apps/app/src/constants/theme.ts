// Design tokens for Chat Drive. A calm, neutral base with one deep-teal accent.
import "@/global.css";

import { Platform } from "react-native";

export interface Palette {
  /** App background behind panes. */
  background: string;
  /** Cards, sheets, sidebar. */
  surface: string;
  /** Inputs, chips, hovered rows. */
  surfaceAlt: string;
  /** Selected row. */
  surfaceSelected: string;
  /** Chat canvas behind bubbles. */
  canvas: string;
  border: string;
  text: string;
  textMuted: string;
  textFaint: string;
  accent: string;
  accentPressed: string;
  /** Text/icons on top of `accent`. */
  onAccent: string;
  accentSoft: string;
  /** Your bubbles (everything is yours). */
  bubble: string;
  bubbleBorder: string;
  bubbleText: string;
  bubbleMeta: string;
  link: string;
  highlight: string;
  danger: string;
  dangerSoft: string;
  warning: string;
  success: string;
  overlay: string;
  shadow: string;
}

export const Colors: { light: Palette; dark: Palette } = {
  light: {
    background: "#F3F5F7",
    surface: "#FFFFFF",
    surfaceAlt: "#EEF1F4",
    surfaceSelected: "#E1EFED",
    canvas: "#F6F8F8",
    border: "#E2E6EA",
    text: "#111827",
    textMuted: "#5B6472",
    textFaint: "#8C95A1",
    accent: "#0E7A72",
    accentPressed: "#0A6560",
    onAccent: "#FFFFFF",
    accentSoft: "#DCF0ED",
    bubble: "#FFFFFF",
    bubbleBorder: "#E3E8EB",
    bubbleText: "#111827",
    bubbleMeta: "#8C95A1",
    link: "#0B6E8F",
    highlight: "#FDE68A",
    danger: "#D03B3B",
    dangerSoft: "#FBE7E7",
    warning: "#B7791F",
    success: "#15803D",
    overlay: "rgba(10, 16, 24, 0.45)",
    shadow: "rgba(16, 24, 40, 0.12)",
  },
  dark: {
    background: "#0B0F14",
    surface: "#121820",
    surfaceAlt: "#1A212B",
    surfaceSelected: "#143331",
    canvas: "#0E1318",
    border: "#232C37",
    text: "#E7ECF2",
    textMuted: "#9BA6B4",
    textFaint: "#6B7685",
    accent: "#2FB3A5",
    accentPressed: "#279A8E",
    onAccent: "#04201D",
    accentSoft: "#123634",
    bubble: "#17202A",
    bubbleBorder: "#222D39",
    bubbleText: "#E7ECF2",
    bubbleMeta: "#7A8695",
    link: "#5CC8E6",
    highlight: "#7A5D12",
    danger: "#F06A6A",
    dangerSoft: "#3A1A1C",
    warning: "#E3B04B",
    success: "#4ADE80",
    overlay: "rgba(0, 0, 0, 0.6)",
    shadow: "rgba(0, 0, 0, 0.5)",
  },
};

/** Colours a chat can have (stored as hex in chats.color). */
export const ChatColors = [
  "#0E7A72", // teal
  "#4F46E5", // indigo
  "#7C3AED", // violet
  "#DB2777", // pink
  "#E11D48", // rose
  "#EA580C", // orange
  "#CA8A04", // amber
  "#16A34A", // green
  "#0284C7", // sky
  "#475569", // slate
] as const;

export const ChatEmojis = [
  "📁", "🔗", "📷", "🎬", "📄", "💡", "🍳", "💼", "🎵", "📚",
  "✈️", "🛒", "❤️", "⭐", "🧠", "🏠", "💰", "🎮", "🌱", "📝",
] as const;

export const Fonts = Platform.select({
  ios: { sans: "system-ui", mono: "ui-monospace" },
  web: { sans: "var(--font-sans)", mono: "var(--font-mono)" },
  default: { sans: "normal", mono: "monospace" },
});

export const Spacing = {
  xxs: 2,
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
} as const;

export const Radius = {
  sm: 8,
  md: 12,
  lg: 16,
  xl: 22,
  pill: 999,
} as const;

/** Wide layout (two panes) from this window width. */
export const WideBreakpoint = 900;
export const SidebarWidth = 360;
/** Max width of bubbles' column in the chat view. */
export const ChatMaxWidth = 860;
