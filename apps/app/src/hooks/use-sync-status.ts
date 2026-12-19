import type { SyncStatus } from "@chatdrive/core";
import { useCallback, useSyncExternalStore } from "react";

import { useClient } from "@/lib/context";

export function useSyncStatus(): SyncStatus {
  const client = useClient();
  // getStatus() returns the same object until the status changes, as useSyncExternalStore needs.
  const subscribe = useCallback((onChange: () => void) => client.onStatus(() => onChange()), [client]);
  const getSnapshot = useCallback(() => client.getStatus(), [client]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
