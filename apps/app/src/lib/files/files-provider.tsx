// Provides FilesContext. While signed out (no sync client) every method is a harmless no-op.
import * as Network from "expo-network";
import { useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import { useAuthInternals } from "@/lib/auth/auth-provider";
import { ClientContext, FilesContext, type FilesService, type UploadProgress } from "@/lib/context";

import { FilesController } from "./files-controller";
import { pickFiles } from "./pick";

const signedOut: FilesService = {
  pick: pickFiles,
  send: async () => {
    throw new Error("Sign in to send files.");
  },
  uploads: {},
  retryUploads: () => {},
  getUri: async () => null,
  save: async () => {},
  open: async () => {},
};

export function FilesProvider({ children }: { children: ReactNode }) {
  const client = useContext(ClientContext);
  const { getToken } = useAuthInternals();
  const controller = useMemo(() => (client ? new FilesController(client, getToken) : null), [client, getToken]);
  const [uploads, setUploads] = useState<Record<string, UploadProgress>>({});

  useEffect(() => {
    if (!controller) {
      setUploads({});
      return;
    }
    const off = controller.subscribe(setUploads);
    controller.start();
    const net = Network.addNetworkStateListener((s) =>
      controller.setOnline(s.isConnected !== false && s.isInternetReachable !== false),
    );
    return () => {
      off();
      net.remove();
      controller.stop();
    };
  }, [controller]);

  const value = useMemo<FilesService>(() => {
    if (!controller) return signedOut;
    return {
      pick: controller.pick,
      send: controller.send,
      uploads,
      retryUploads: controller.retryUploads,
      getUri: controller.getUri,
      save: controller.save,
      open: controller.open,
    };
  }, [controller, uploads]);

  return <FilesContext.Provider value={value}>{children}</FilesContext.Provider>;
}
