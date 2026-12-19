import type { SyncStatus } from "@chatdrive/core";
import { useEffect, useState } from "react";

import { useClient } from "@/lib/context";

export function useSyncStatus(): SyncStatus {
  const client = useClient();
  const [status, setStatus] = useState<SyncStatus>(() => client.getStatus());
  useEffect(() => {
    setStatus(client.getStatus());
    return client.onStatus(setStatus);
  }, [client]);
  return status;
}
