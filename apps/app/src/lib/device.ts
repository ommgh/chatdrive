import * as Device from "expo-device";
import { Platform } from "react-native";

import { isDesktop } from "@/lib/desktop";

/** Shown on items as "sent from …". */
export function deviceName(): string {
  if (Platform.OS === "ios") return Device.deviceType === Device.DeviceType.TABLET ? "iPad" : "iPhone";
  if (Platform.OS === "android") return Device.deviceType === Device.DeviceType.TABLET ? "Android tablet" : "Android";
  return isDesktop() ? "Desktop" : "Web";
}
