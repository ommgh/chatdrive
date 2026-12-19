// For src/app/+native-intent.tsx (owned by the UI workstream):
//
//   export { redirectSystemPath } from "@/lib/share-intent/native-intent";
//
// iOS opens the app with chatdrive://dataUrl=chatdriveShareKey#… after a share; without this,
// Expo Router would treat that as an unknown route. The share itself arrives through
// useShareIntent() (ShareIntentContext).
import { getShareExtensionKey } from "expo-share-intent";

export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  try {
    if (path.includes(`dataUrl=${getShareExtensionKey()}`)) return "/";
    return path;
  } catch {
    return "/";
  }
}
