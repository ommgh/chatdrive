// Chat Drive design tokens. Brand: soft lilac paper, ink text, one violet→indigo accent that
// glows; an editorial serif for display type, Inter for UI, Geist Mono for small uppercase labels.
// See docs/DESIGN.md for the system and how to use it.
import "@/global.css";

export interface Palette {
  /** App background behind panes ("Paper" / "Ink"). */
  background: string;
  /** Cards, sheets, sidebar. */
  surface: string;
  /** Inputs, chips, hovered rows ("Lavender Mist"). */
  surfaceAlt: string;
  /** Selected row. */
  surfaceSelected: string;
  /** Chat canvas behind bubbles. */
  canvas: string;
  border: string;
  text: string;
  textMuted: string;
  textFaint: string;
  /** "Clarity Violet"-style brand accent: buttons, focus, selection. */
  accent: string;
  accentPressed: string;
  /** Text/icons on top of `accent`. */
  onAccent: string;
  accentSoft: string;
  /** Second brand colour ("Deep Indigo"): end of gradients, links. */
  accent2: string;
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
  /** Soft violet glow behind hero areas and the composer. */
  glow: string;
  /** Always-dark ink (dark pills, tooltips) and the text on it. */
  ink: string;
  onInk: string;
  /** Brand gradient stops, light → deep. */
  gradient: readonly [string, string, string];
}

/** Named brand colours (the swatch row). */
export const Brand = {
  paper: "#F5F4F8",
  lavenderMist: "#DCD5F0",
  signalLilac: "#E6DAFF",
  lilacEdge: "#C9A8FF",
  violet: "#8A44F2",
  indigo: "#5B4AF4",
  ink: "#0D0A16",
} as const;

export const Colors: { light: Palette; dark: Palette } = {
  light: {
    background: Brand.paper,
    surface: "#FFFFFF",
    surfaceAlt: "#EFECF6",
    surfaceSelected: "#ECE4FF",
    canvas: "#F8F7FB",
    border: "#E5E0EF",
    text: Brand.ink,
    textMuted: "#5D5772",
    textFaint: "#968FA9",
    accent: "#7A45F0",
    accentPressed: "#6634DD",
    onAccent: "#FFFFFF",
    accentSoft: "#EFE7FF",
    accent2: Brand.indigo,
    bubble: "#FFFFFF",
    bubbleBorder: "#E8E2F4",
    bubbleText: Brand.ink,
    bubbleMeta: "#968FA9",
    link: "#5B4AF4",
    highlight: Brand.signalLilac,
    danger: "#D6334C",
    dangerSoft: "#FCE9ED",
    warning: "#B7791F",
    success: "#1E9A62",
    overlay: "rgba(13, 10, 22, 0.40)",
    shadow: "rgba(64, 32, 150, 0.14)",
    glow: "rgba(138, 68, 242, 0.16)",
    ink: Brand.ink,
    onInk: "#F5F4F8",
    gradient: ["#A57AFF", Brand.violet, Brand.indigo],
  },
  dark: {
    background: Brand.ink,
    surface: "#14101E",
    surfaceAlt: "#1D1829",
    surfaceSelected: "#271D40",
    canvas: "#100C19",
    border: "#2A2439",
    text: "#F3F0FA",
    textMuted: "#A9A1BF",
    textFaint: "#6F6887",
    accent: "#9B6BFF",
    accentPressed: "#8857F7",
    onAccent: "#FFFFFF",
    accentSoft: "#261B45",
    accent2: "#7C6DFF",
    bubble: "#191424",
    bubbleBorder: "#2A2339",
    bubbleText: "#F3F0FA",
    bubbleMeta: "#7E7796",
    link: "#B9A0FF",
    highlight: "#47307F",
    danger: "#FF6B81",
    dangerSoft: "#3A1622",
    warning: "#E3B04B",
    success: "#4AD895",
    overlay: "rgba(0, 0, 0, 0.62)",
    shadow: "rgba(0, 0, 0, 0.55)",
    glow: "rgba(138, 68, 242, 0.26)",
    ink: "#F3F0FA",
    onInk: Brand.ink,
    gradient: ["#A57AFF", Brand.violet, Brand.indigo],
  },
};

/** Colours a chat can have (stored as hex in chats.color). Brand hues first. */
export const ChatColors = [
  "#7A45F0", // violet
  "#5B4AF4", // indigo
  "#B57BFF", // lilac
  "#E0508F", // orchid
  "#E5484D", // rose
  "#F07A3A", // apricot
  "#D29A16", // amber
  "#2FA36B", // jade
  "#3B8FE5", // sky
  "#6B6684", // slate
] as const;

export const ChatEmojis = [
  "📁", "🔗", "📷", "🎬", "📄", "💡", "🍳", "💼", "🎵", "📚",
  "✈️", "🛒", "❤️", "⭐", "🧠", "🏠", "💰", "🎮", "🌱", "📝",
] as const;

/**
 * Font families, loaded in the root layout with expo-font (same names on every platform).
 * Custom fonts don't synthesise weights on Android, so each weight is its own family: pick the
 * family, never `fontWeight`.
 */
export const Fonts = {
  display: "InstrumentSerif_400Regular",
  displayItalic: "InstrumentSerif_400Regular_Italic",
  sans: "Inter_400Regular",
  sansMedium: "Inter_500Medium",
  sansSemiBold: "Inter_600SemiBold",
  sansBold: "Inter_700Bold",
  mono: "GeistMono_400Regular",
  monoMedium: "GeistMono_500Medium",
} as const;

export const Spacing = {
  xxs: 2,
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
  xxxl: 48,
} as const;

export const Radius = {
  sm: 10,
  md: 14,
  lg: 20,
  xl: 28,
  pill: 999,
} as const;

/** Wide layout (two panes) from this window width. */
export const WideBreakpoint = 900;
export const SidebarWidth = 360;
/** Max width of bubbles' column in the chat view. */
export const ChatMaxWidth = 820;
