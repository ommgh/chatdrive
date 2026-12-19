// One item in a chat, rendered by kind. Everything is yours, so bubbles sit on the right.
import type { Blob, Item } from "@chatdrive/core";
import { Image } from "expo-image";
import { memo, useState, type ReactNode } from "react";
import { Linking, Platform, Pressable, StyleSheet, Text, View } from "react-native";

import {
  clock,
  deviceLabel,
  duration,
  extLabel,
  fileIcon,
  fileSize,
  hostOf,
  itemFilename,
  linkify,
  linkMeta,
} from "@/components/format";
import { Icon } from "@/components/icon";
import type { MenuAnchor } from "@/components/overlay";
import { AppText, IconButton, textStyles, Touchable } from "@/components/ui";
import { contextMenuProps } from "@/components/web-events";
import { Radius } from "@/constants/theme";
import { useBlobUri, useUpload } from "@/hooks/use-blob-uri";
import { useBlob } from "@/hooks/use-items";
import { useTheme } from "@/hooks/use-theme";
import { useFiles, type UploadProgress } from "@/lib/context";

export interface ItemBubbleProps {
  item: Item;
  /** Long-press, right-click or the hover "⋯" button. */
  onMenu: (item: Item, anchor: MenuAnchor | null) => void;
  onOpenImage: (item: Item) => void;
  highlighted?: boolean;
  /** Tighter spacing when the previous item is close in time. */
  grouped?: boolean;
  /** Shown above the bubble (e.g. the chat name in Starred). */
  header?: ReactNode;
  /** Bubble max width in px (computed by the list from its width). */
  maxWidth: number;
}

export const ItemBubble = memo(function ItemBubble({ item, onMenu, onOpenImage, highlighted, grouped, header, maxWidth }: ItemBubbleProps) {
  const t = useTheme();
  const [hovered, setHovered] = useState(false);
  const media = item.kind === "image" || item.kind === "video";

  return (
    <View
      style={[styles.outer, { marginTop: grouped ? 3 : 10 }]}
      {...(Platform.OS === "web"
        ? ({ onMouseEnter: () => setHovered(true), onMouseLeave: () => setHovered(false) } as object)
        : null)}
    >
      {header}
      <View style={styles.line}>
        {hovered ? (
          <IconButton
            icon="more"
            label="Item actions"
            size={18}
            onPress={() => onMenu(item, null)}
            style={{ marginRight: 4 }}
          />
        ) : null}
        <Pressable
          onLongPress={() => onMenu(item, null)}
          delayLongPress={300}
          {...contextMenuProps((a) => onMenu(item, a))}
          style={[
            styles.bubble,
            {
              maxWidth,
              backgroundColor: t.bubble,
              borderColor: highlighted ? t.accent : t.bubbleBorder,
              borderWidth: highlighted ? 2 : 1,
              shadowColor: highlighted ? "#7A45F0" : t.shadow,
              shadowOpacity: highlighted ? 0.35 : t.scheme === "dark" ? 0 : 0.6,
              padding: media ? 4 : item.kind === "text" ? 0 : 6,
            },
          ]}
        >
          <Body item={item} onOpenImage={onOpenImage} maxWidth={maxWidth} />
          <Footer item={item} overlay={media && !item.text} />
        </Pressable>
      </View>
    </View>
  );
});

function Body({ item, onOpenImage, maxWidth }: { item: Item; onOpenImage: (i: Item) => void; maxWidth: number }) {
  switch (item.kind) {
    case "text":
      return <TextBody text={item.text ?? ""} />;
    case "link":
      return <LinkBody item={item} />;
    case "image":
      return <ImageBody item={item} onOpen={() => onOpenImage(item)} maxWidth={maxWidth - 8} />;
    case "video":
      return <VideoBody item={item} maxWidth={maxWidth - 8} />;
    case "audio":
    case "file":
      return <FileBody item={item} />;
  }
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

export function LinkedText({ text, style }: { text: string; style?: object }) {
  const t = useTheme();
  return (
    <Text selectable style={[textStyles.body, { color: t.bubbleText }, style]}>
      {linkify(text).map((p, i) =>
        p.url ? (
          <Text
            key={i}
            style={{ color: t.link, textDecorationLine: "underline" }}
            onPress={() => void Linking.openURL(p.url!)}
            accessibilityRole="link"
          >
            {p.text}
          </Text>
        ) : (
          <Text key={i}>{p.text}</Text>
        ),
      )}
    </Text>
  );
}

function TextBody({ text }: { text: string }) {
  return (
    <View style={styles.textPad}>
      <LinkedText text={text} />
    </View>
  );
}

function Caption({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <View style={{ paddingHorizontal: 8, paddingTop: 6 }}>
      <LinkedText text={text} />
    </View>
  );
}

// ---------------------------------------------------------------------------
// Link
// ---------------------------------------------------------------------------

function LinkBody({ item }: { item: Item }) {
  const t = useTheme();
  const meta = linkMeta(item);
  const url = meta?.url ?? item.text ?? "";
  const image = useBlobUri(meta?.image_blob_id ?? null, "original");
  const unfurled = !!(meta?.title || meta?.description);
  return (
    <View>
      <Touchable
        onPress={() => void Linking.openURL(url)}
        accessibilityRole="link"
        accessibilityLabel={meta?.title ?? url}
        hoverStyle={{ opacity: 0.92 }}
        style={[styles.linkCard, { backgroundColor: t.surfaceAlt }]}
      >
        {image ? (
          <Image source={{ uri: image }} style={styles.linkImage} contentFit="cover" transition={150} />
        ) : null}
        <View style={{ padding: 10, gap: 3 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
            <Icon name="link" size={13} color={t.textFaint} />
            <AppText variant="label" tone="accent" numberOfLines={1} style={{ flexShrink: 1 }}>
              {meta?.site_name || hostOf(url)}
            </AppText>
          </View>
          {unfurled ? (
            <>
              {meta?.title ? (
                <AppText variant="bodyStrong" numberOfLines={2}>
                  {meta.title}
                </AppText>
              ) : null}
              {meta?.description ? (
                <AppText variant="small" tone="muted" numberOfLines={2}>
                  {meta.description}
                </AppText>
              ) : null}
            </>
          ) : (
            <AppText variant="small" tone="faint">
              Fetching preview…
            </AppText>
          )}
        </View>
      </Touchable>
      <Text selectable numberOfLines={2} style={[textStyles.small, { color: t.link, paddingHorizontal: 6, paddingTop: 6 }]} onPress={() => void Linking.openURL(url)}>
        {url}
      </Text>
      <Caption text={item.text && item.text.trim() !== url ? item.text : null} />
    </View>
  );
}

// ---------------------------------------------------------------------------
// Image / video
// ---------------------------------------------------------------------------

function mediaSize(blob: Blob | null, maxWidth: number): { width: number; height: number } {
  const maxW = Math.min(maxWidth, 340);
  const maxH = 380;
  const w = blob?.width ?? 4;
  const h = blob?.height ?? 3;
  const ratio = w / h;
  let width = maxW;
  let height = width / ratio;
  if (height > maxH) {
    height = maxH;
    width = Math.max(140, height * ratio);
  }
  return { width: Math.round(width), height: Math.round(height) };
}

function ImageBody({ item, onOpen, maxWidth }: { item: Item; onOpen: () => void; maxWidth: number }) {
  const t = useTheme();
  const blob = useBlob(item.blob_id);
  const uri = useBlobUri(item.blob_id, "thumb");
  const upload = useUpload(item.blob_id);
  const size = mediaSize(blob, maxWidth);
  return (
    <View>
      <Touchable onPress={onOpen} accessibilityRole="imagebutton" accessibilityLabel="Open photo" hoverStyle={{ opacity: 0.95 }}>
        <View style={[size, styles.media, { backgroundColor: t.surfaceAlt }]}>
          {uri ? (
            <Image source={{ uri }} style={StyleSheet.absoluteFill} contentFit="cover" transition={150} recyclingKey={item.id} />
          ) : (
            <View style={styles.center}>
              <Icon name="photo" size={28} color={t.textFaint} />
            </View>
          )}
          <UploadOverlay upload={upload} />
        </View>
      </Touchable>
      <Caption text={item.text} />
    </View>
  );
}

function VideoBody({ item, maxWidth }: { item: Item; maxWidth: number }) {
  const files = useFiles();
  const blob = useBlob(item.blob_id);
  const hasThumb = !!blob?.thumb_r2_key;
  const thumb = useBlobUri(hasThumb ? item.blob_id : null, "thumb");
  const upload = useUpload(item.blob_id);
  const size = mediaSize(blob?.width ? blob : null, maxWidth);
  return (
    <View>
      <Touchable onPress={() => void files.open(item.id)} accessibilityRole="button" accessibilityLabel="Play video" hoverStyle={{ opacity: 0.95 }}>
        <View style={[size, styles.media, { backgroundColor: "#0B0F14" }]}>
          {thumb ? <Image source={{ uri: thumb }} style={StyleSheet.absoluteFill} contentFit="cover" /> : null}
          <View style={styles.center}>
            <View style={styles.playButton}>
              <Icon name="play" size={28} color="#fff" />
            </View>
          </View>
          <View style={styles.videoMeta}>
            <AppText variant="caption" style={{ color: "#fff" }} numberOfLines={1}>
              {[duration(blob?.duration_ms), fileSize(blob?.size)].filter(Boolean).join(" · ") || itemFilename(item)}
            </AppText>
          </View>
          <UploadOverlay upload={upload} />
        </View>
      </Touchable>
      <Caption text={item.text} />
    </View>
  );
}

function UploadOverlay({ upload }: { upload: UploadProgress | null }) {
  const files = useFiles();
  if (!upload || upload.status === "done") return null;
  const failed = upload.status === "failed";
  return (
    <View style={[StyleSheet.absoluteFill, styles.uploadOverlay]}>
      {failed ? (
        <Touchable onPress={() => files.retryUploads()} style={styles.uploadPill} accessibilityRole="button" accessibilityLabel="Retry upload">
          <Icon name="retry" size={16} color="#fff" />
          <AppText variant="smallStrong" style={{ color: "#fff" }}>
            Retry
          </AppText>
        </Touchable>
      ) : (
        <View style={styles.uploadPill}>
          <ProgressRing progress={upload.progress} />
          <AppText variant="smallStrong" style={{ color: "#fff" }}>
            {upload.status === "hashing" ? "Preparing" : upload.status === "queued" ? "Waiting" : `${Math.round(upload.progress * 100)}%`}
          </AppText>
        </View>
      )}
    </View>
  );
}

function ProgressRing({ progress }: { progress: number }) {
  return (
    <View style={styles.ringTrack}>
      <View style={[styles.ringFill, { width: `${Math.max(4, Math.min(100, progress * 100))}%` }]} />
    </View>
  );
}

// ---------------------------------------------------------------------------
// Files and audio
// ---------------------------------------------------------------------------

function FileBody({ item }: { item: Item }) {
  const t = useTheme();
  const files = useFiles();
  const blob = useBlob(item.blob_id);
  const upload = useUpload(item.blob_id);
  const name = itemFilename(item);
  const icon = item.kind === "audio" ? "audio" : fileIcon(name, blob?.mime);
  const ext = extLabel(name);
  const details = [item.kind === "audio" ? duration(blob?.duration_ms) : null, fileSize(blob?.size), ext].filter(Boolean).join(" · ");
  const uploading = upload && upload.status !== "done";
  return (
    <View style={{ minWidth: 240 }}>
      <Touchable
        onPress={() => void files.open(item.id)}
        accessibilityRole="button"
        accessibilityLabel={`Open ${name}`}
        style={[styles.fileCard, { backgroundColor: t.surfaceAlt }]}
      >
        <View style={[styles.fileIcon, { backgroundColor: t.accentSoft }]}>
          <Icon name={icon} size={22} color={t.accent} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <AppText variant="bodyStrong" numberOfLines={2}>
            {name}
          </AppText>
          <AppText variant="caption" tone="faint" numberOfLines={1}>
            {uploading
              ? upload.status === "failed"
                ? "Upload failed"
                : `Uploading ${Math.round(upload.progress * 100)}%`
              : details}
          </AppText>
        </View>
        {upload?.status === "failed" ? (
          <IconButton icon="retry" label="Retry upload" onPress={() => files.retryUploads()} color={t.danger} />
        ) : (
          <IconButton icon="download" label={`Save ${name}`} onPress={() => void files.save(item.id)} color={t.textMuted} />
        )}
      </Touchable>
      {uploading && upload.status !== "failed" ? (
        <View style={[styles.barTrack, { backgroundColor: t.border }]}>
          <View style={[styles.barFill, { backgroundColor: t.accent, width: `${Math.round(upload.progress * 100)}%` }]} />
        </View>
      ) : null}
      <Caption text={item.text} />
    </View>
  );
}

// ---------------------------------------------------------------------------
// Footer
// ---------------------------------------------------------------------------

function Footer({ item, overlay }: { item: Item; overlay: boolean }) {
  const t = useTheme();
  const device = deviceLabel(item);
  const color = overlay ? "#fff" : t.bubbleMeta;
  const content = (
    <>
      {item.starred ? <Icon name="star" size={12} color={overlay ? "#E6DAFF" : t.accent} /> : null}
      {device ? (
        <AppText variant="label" style={{ color, letterSpacing: 0.6, fontSize: 9.5 }} numberOfLines={1}>
          {device} ·
        </AppText>
      ) : null}
      <AppText variant="label" style={{ color, letterSpacing: 0.6, fontSize: 9.5 }}>
        {clock(item.created_at)}
      </AppText>
    </>
  );
  if (overlay) {
    return <View style={styles.footerOverlay}>{content}</View>;
  }
  return <View style={[styles.footer, item.kind === "text" && { paddingHorizontal: 14, paddingBottom: 8, marginTop: -2 }]}>{content}</View>;
}

const styles = StyleSheet.create({
  outer: { paddingHorizontal: 14, alignItems: "flex-end" },
  line: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", maxWidth: "100%" },
  bubble: {
    borderRadius: Radius.lg,
    borderBottomRightRadius: 6,
    overflow: "hidden",
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 3 },
  },
  textPad: { paddingHorizontal: 14, paddingTop: 10, paddingBottom: 4 },
  linkCard: { borderRadius: Radius.md, overflow: "hidden", minWidth: 240 },
  linkImage: { width: "100%", aspectRatio: 1.91, maxHeight: 200 },
  media: { borderRadius: Radius.md + 2, overflow: "hidden" },
  center: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
  playButton: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: "rgba(0,0,0,0.45)",
    alignItems: "center",
    justifyContent: "center",
  },
  videoMeta: {
    position: "absolute",
    left: 8,
    bottom: 8,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 10,
    backgroundColor: "rgba(0,0,0,0.5)",
    maxWidth: "70%",
  },
  uploadOverlay: { backgroundColor: "rgba(0,0,0,0.28)", alignItems: "center", justifyContent: "center" },
  uploadPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: "rgba(0,0,0,0.55)",
  },
  ringTrack: { width: 44, height: 4, borderRadius: 2, backgroundColor: "rgba(255,255,255,0.3)", overflow: "hidden" },
  ringFill: { height: 4, backgroundColor: "#fff" },
  fileCard: { flexDirection: "row", alignItems: "center", gap: 10, padding: 10, borderRadius: Radius.md },
  fileIcon: { width: 44, height: 44, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  barTrack: { height: 3, borderRadius: 2, marginHorizontal: 10, marginTop: 6, overflow: "hidden" },
  barFill: { height: 3 },
  footer: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 4, paddingHorizontal: 6, paddingTop: 4, paddingBottom: 2 },
  footerOverlay: {
    position: "absolute",
    right: 10,
    bottom: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 10,
    backgroundColor: "rgba(0,0,0,0.45)",
  },
});
