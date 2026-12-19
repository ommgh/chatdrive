import { Platform } from "react-native";

import type { MenuAnchor } from "@/components/overlay";

type MouseLike = { preventDefault(): void; clientX?: number; clientY?: number; nativeEvent?: { clientX?: number; clientY?: number } };

/** Right-click handler props for web/desktop (spread onto a View or Pressable). Empty on native. */
export function contextMenuProps(onMenu: (anchor: MenuAnchor) => void): object {
  if (Platform.OS !== "web") return {};
  return {
    onContextMenu: (e: MouseLike) => {
      e.preventDefault();
      onMenu({ x: e.nativeEvent?.clientX ?? e.clientX ?? 0, y: e.nativeEvent?.clientY ?? e.clientY ?? 0 });
    },
  };
}

/** Anchor from a press event (web gives page coordinates), for menus opened by a button. */
export function anchorFromPress(e: { nativeEvent?: { pageX?: number; pageY?: number } }): MenuAnchor | null {
  if (Platform.OS !== "web") return null;
  const x = e.nativeEvent?.pageX;
  const y = e.nativeEvent?.pageY;
  return x != null && y != null ? { x, y } : null;
}
