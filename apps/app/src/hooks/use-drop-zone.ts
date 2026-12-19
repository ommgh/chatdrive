import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Platform } from "react-native";

import type { LocalFile } from "@/lib/context";

/** A LocalFile for a browser File (drop, paste, <input>). */
export function localFileFromFile(file: File): LocalFile {
  const ext = file.type.split("/")[1]?.replace("jpeg", "jpg") ?? "bin";
  return {
    uri: URL.createObjectURL(file),
    name: file.name || `Pasted ${new Date().toISOString().slice(0, 19).replace("T", " ")}.${ext}`,
    mime: file.type || "application/octet-stream",
    size: file.size,
    file,
  };
}

function hasFiles(e: DragEvent): boolean {
  return !!e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files");
}

/**
 * Web/desktop: drag-and-drop files onto the element behind `ref`. Returns true while files are
 * dragged over it. No-op on native.
 */
export function useDropZone(ref: RefObject<unknown>, onFiles: (files: LocalFile[]) => void): boolean {
  const [over, setOver] = useState(false);
  const cb = useRef(onFiles);
  useLayoutEffect(() => {
    cb.current = onFiles;
  });

  useEffect(() => {
    if (Platform.OS !== "web") return;
    const el = ref.current as HTMLElement | null;
    if (!el || typeof el.addEventListener !== "function") return;
    let depth = 0;
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      setOver(true);
    };
    const overFn = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "copy";
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setOver(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length) cb.current(files.map(localFileFromFile));
    };
    el.addEventListener("dragenter", enter);
    el.addEventListener("dragover", overFn);
    el.addEventListener("dragleave", leave);
    el.addEventListener("drop", drop);
    return () => {
      el.removeEventListener("dragenter", enter);
      el.removeEventListener("dragover", overFn);
      el.removeEventListener("dragleave", leave);
      el.removeEventListener("drop", drop);
    };
  }, [ref]);

  return over;
}
