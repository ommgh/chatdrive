import type { Id } from "@chatdrive/core";
import { router, usePathname } from "expo-router";
import { useCallback } from "react";

import { useIsWide } from "@/hooks/use-theme";

/**
 * Opening screens from the list. Phones push onto the stack; in the two-pane layout the right
 * pane is replaced instead, so it never builds up history behind the sidebar.
 */
export function useOpen() {
  const wide = useIsWide();
  const pathname = usePathname();
  const go = useCallback(
    (href: Parameters<typeof router.push>[0]) => {
      if (wide && pathname !== "/") router.replace(href);
      else router.push(href);
    },
    [wide, pathname],
  );
  return {
    chat: (id: Id, itemId?: Id) => go({ pathname: "/chat/[id]", params: itemId ? { id, item: itemId } : { id } }),
    search: (chatId?: Id) => go(chatId ? { pathname: "/search", params: { chat: chatId } } : "/search"),
    library: (kind: "links" | "media" | "files" | "starred") => go({ pathname: "/library/[kind]", params: { kind } }),
    settings: () => go("/settings"),
  };
}

export function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace("/");
}
