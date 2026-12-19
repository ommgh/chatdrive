// Web/desktop have no system share sheet into the app (desktop uses drag-and-drop instead).
import type { ReactNode } from "react";

import { ShareIntentContext, type ShareIntentState } from "@/lib/context";

const none: ShareIntentState = { pending: null, clear: () => {} };

export function ShareIntentProvider({ children }: { children: ReactNode }) {
  return <ShareIntentContext.Provider value={none}>{children}</ShareIntentContext.Provider>;
}
