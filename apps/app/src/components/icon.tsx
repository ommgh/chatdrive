import { SymbolView, type AndroidSymbol, type SFSymbol } from "expo-symbols";
import type { ColorValue, StyleProp, ViewStyle } from "react-native";

// One semantic name → SF Symbol (iOS) and Material Symbol (Android, web, desktop).
const ICONS = {
  search: ["magnifyingglass", "search"],
  add: ["plus", "add"],
  send: ["arrow.up", "arrow_upward"],
  attach: ["paperclip", "attach_file"],
  photo: ["photo", "image"],
  camera: ["camera", "photo_camera"],
  doc: ["doc.text", "description"],
  file: ["doc", "draft"],
  pdf: ["doc.richtext", "picture_as_pdf"],
  video: ["play.rectangle", "movie"],
  play: ["play.fill", "play_arrow"],
  audio: ["waveform", "graphic_eq"],
  link: ["link", "link"],
  star: ["star.fill", "star"],
  pin: ["pin.fill", "push_pin"],
  unpin: ["pin.slash", "keep_off"],
  trash: ["trash", "delete"],
  edit: ["pencil", "edit"],
  copy: ["doc.on.doc", "content_copy"],
  move: ["folder", "drive_file_move"],
  back: ["chevron.left", "arrow_back"],
  close: ["xmark", "close"],
  more: ["ellipsis", "more_horiz"],
  settings: ["gearshape", "settings"],
  cloudDone: ["checkmark.icloud", "cloud_done"],
  cloudOff: ["icloud.slash", "cloud_off"],
  sync: ["arrow.triangle.2.circlepath", "sync"],
  download: ["arrow.down.circle", "download"],
  open: ["arrow.up.right.square", "open_in_new"],
  share: ["square.and.arrow.up", "share"],
  check: ["checkmark", "check"],
  error: ["exclamationmark.circle", "error"],
  media: ["photo.on.rectangle", "photo_library"],
  signOut: ["rectangle.portrait.and.arrow.right", "logout"],
  chats: ["bubble.left.and.bubble.right", "forum"],
  retry: ["arrow.clockwise", "refresh"],
  chevronRight: ["chevron.right", "chevron_right"],
  chevronDown: ["chevron.down", "expand_more"],
  folder: ["folder", "folder_open"],
  mail: ["envelope", "mail"],
  lock: ["lock", "lock"],
  person: ["person", "person"],
  inbox: ["tray.and.arrow.down", "inbox"],
  upload: ["arrow.up.doc", "upload_file"],
} as const satisfies Record<string, readonly [SFSymbol, AndroidSymbol]>;

export type IconName = keyof typeof ICONS;

export function Icon({
  name,
  size = 20,
  color,
  style,
}: {
  name: IconName;
  size?: number;
  color: ColorValue;
  style?: StyleProp<ViewStyle>;
}) {
  const [ios, material] = ICONS[name];
  return (
    <SymbolView
      name={{ ios, android: material, web: material }}
      size={size}
      tintColor={color}
      style={style}
      pointerEvents="none"
    />
  );
}
