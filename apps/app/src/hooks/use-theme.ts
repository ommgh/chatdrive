import { useWindowDimensions } from "react-native";

import { Colors, WideBreakpoint, type Palette } from "@/constants/theme";
import { useColorScheme } from "@/hooks/use-color-scheme";

export function useTheme(): Palette & { scheme: "light" | "dark" } {
  const scheme = useColorScheme() === "dark" ? "dark" : "light";
  return { ...Colors[scheme], scheme };
}

/** Two-pane layout (web/desktop/tablet landscape). */
export function useIsWide(): boolean {
  const { width } = useWindowDimensions();
  return width >= WideBreakpoint;
}
