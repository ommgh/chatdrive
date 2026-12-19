// System pickers → LocalFile[]. Originals, no compression; [] when cancelled or not permitted.
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { Platform } from "react-native";

import type { FileSource, LocalFile } from "@/lib/context";

import { extForMime, mimeFor } from "./kinds";

function fromAsset(a: ImagePicker.ImagePickerAsset, i: number): LocalFile {
  const fallbackMime = a.type === "video" || a.type === "pairedVideo" ? "video/mp4" : "image/jpeg";
  const mime = mimeFor(a.fileName ?? a.file?.name ?? "", a.mimeType ?? a.file?.type ?? fallbackMime);
  const ext = extForMime(mime);
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  const name = a.fileName ?? a.file?.name ?? `${a.type === "video" ? "VID" : "IMG"}_${stamp}_${i + 1}${ext ? `.${ext}` : ""}`;
  return {
    uri: a.uri,
    name,
    mime,
    size: a.fileSize ?? a.file?.size ?? 0,
    width: a.width || null,
    height: a.height || null,
    duration_ms: a.duration ?? null,
    file: a.file,
  };
}

export async function pickFiles(source: FileSource): Promise<LocalFile[]> {
  if (source === "documents") {
    const res = await DocumentPicker.getDocumentAsync({ type: "*/*", multiple: true, copyToCacheDirectory: true });
    if (res.canceled) return [];
    return res.assets.map((a) => ({
      uri: a.uri,
      name: a.name,
      mime: mimeFor(a.name, a.mimeType ?? a.file?.type),
      size: a.size ?? a.file?.size ?? 0,
      file: a.file,
    }));
  }

  const options: ImagePicker.ImagePickerOptions = {
    mediaTypes: ["images", "videos"],
    quality: 1,
    exif: false,
    base64: false,
    // iOS: hand over the stored representation (HEIC/HEVC) instead of transcoding it.
    preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Current,
  };

  if (source === "camera") {
    if (Platform.OS === "web") return [];
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) return [];
    const res = await ImagePicker.launchCameraAsync(options);
    return res.canceled ? [] : res.assets.map(fromAsset);
  }

  const res = await ImagePicker.launchImageLibraryAsync({ ...options, allowsMultipleSelection: true, selectionLimit: 0 });
  return res.canceled ? [] : res.assets.map(fromAsset);
}
