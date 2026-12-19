import { Platform } from "react-native";

/**
 * Optional bridge the desktop shell can install on window:
 *   window.chatdriveDesktop = { closeQuickSend(): void }
 * Falls back to hiding the current Tauri window when the global Tauri API is exposed.
 */
type DesktopBridge = { closeQuickSend?: () => void | Promise<void> };
type TauriGlobal = { window?: { getCurrentWindow?: () => { hide(): Promise<void> } } };

/** Close (hide) the quick-send window. */
export function closeQuickSend() {
  if (Platform.OS !== "web" || typeof window === "undefined") return;
  const w = window as unknown as { chatdriveDesktop?: DesktopBridge; __TAURI__?: TauriGlobal };
  if (w.chatdriveDesktop?.closeQuickSend) {
    void w.chatdriveDesktop.closeQuickSend();
    return;
  }
  void w.__TAURI__?.window?.getCurrentWindow?.().hide();
}

