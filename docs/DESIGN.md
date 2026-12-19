# Chat Drive design system

The look: soft lilac paper, ink text, one violet→indigo accent that glows, an editorial serif for
display type, Inter for everything you read, and tiny uppercase mono labels for metadata. Calm,
premium, a little editorial. Everything lives in code, so screens can't drift:

- Tokens: `apps/app/src/constants/theme.ts` (`Brand`, `Colors.light/dark`, `Fonts`, `Spacing`, `Radius`).
- Components: `apps/app/src/components/ui.tsx`.
- Brand assets: `apps/app/assets/brand/` (SVG sources) → generated PNGs in `apps/app/assets/images/`
  and `apps/desktop/src-tauri/icons/`.

## Colour

Named brand colours (`Brand`):

| Name | Hex | Use |
|---|---|---|
| Paper | `#F5F4F8` | Light background |
| Lavender Mist | `#DCD5F0` | Quiet fills, borders in brand art |
| Signal Lilac | `#E6DAFF` | Search highlight, soft selections |
| Lilac Edge | `#C9A8FF` | Gradient highlights |
| Violet | `#8A44F2` | Gradient middle, glow colour |
| Indigo | `#5B4AF4` | Gradient end, links |
| Ink | `#0D0A16` | Text in light mode, background in dark mode |

Semantic tokens (`Palette`) are what components use: `background`, `surface`, `surfaceAlt`,
`canvas`, `border`, `text`/`textMuted`/`textFaint`, `accent` (`#7A45F0` light, `#9B6BFF` dark;
readable on white and on ink), `accentSoft`, `accent2`, `glow`, `ink`/`onInk`, `gradient`.
Never hard-code a hex in a screen; add a token instead. Chat colours (`ChatColors`) start with the
brand hues.

Rules:
- One accent. Violet means "brand or action": primary button, send, focus ring, selection, pins.
- The gradient (`BrandGradient`, `t.gradient`) is for the few hero moments: primary buttons, the
  send button, the new-chat button, the app badge, the sign-in hero, the account avatar.
- Glow (`Glow`) is a soft violet haze behind the top of a screen or behind the composer. Keep it
  faint (`strength` 0.5–1).
- Dark mode is ink, not grey: `#0D0A16` background, violet a step lighter.

## Type

| Variant | Font | Size/line | Use |
|---|---|---|---|
| `display` | Instrument Serif | 44/48 (hero up to 64) | Sign-in hero, welcome pane |
| `title` | Instrument Serif | 32/38 | Screen titles, sheet titles, empty states |
| `heading` | Inter SemiBold | 17/22 | Card titles, names |
| `body` / `bodyStrong` | Inter / Inter SemiBold | 15/22 | Messages, rows |
| `small` / `smallStrong` | Inter / Inter Medium | 13/18 | Secondary text, chips |
| `caption` | Inter Medium | 11.5/15 | Rare; prefer `label` |
| `label` | Geist Mono Medium, uppercase, +1.2 tracking | 10.5/14 | Section labels, times, sync state, hosts, eyebrows |
| `mono` | Geist Mono | 13/18 | Code-ish values |

Fonts load in `src/app/_layout.tsx` (`@expo-google-fonts/*`); each weight is its own family, so
set `fontFamily` from `Fonts`, never `fontWeight` (Android doesn't synthesise weights for custom fonts).
Serif is for a few large words; never set body text in it.

## Shape and depth

- Radius: 10 / 14 / 20 / 28 / pill. Buttons and chips are pills; cards 20; sheets and the composer 26–28.
- Borders are 1px `border` (hairline on large cards). Shadows are violet-tinted and soft
  (`shadowColor` violet, low opacity, large radius); only the primary button, FAB, composer,
  selected row and sheets get them.

## Components (`ui.tsx`)

- `AppText` (variants above, tones `default|muted|faint|accent|danger|onAccent`).
- `Button` (`primary` gradient pill, `secondary` outlined, `danger` soft red, `ghost`).
- `IconButton` (`plain|soft|filled`; filled = gradient circle), `Chip` (outlined pill; selected = ink pill).
- `Field` (outlined, violet focus border and 4px glow ring on web).
- `ChatAvatar` (tinted squircle, emoji or serif initial), `Card`, `Divider`, `Spinner`, `EmptyState` (serif title).
- Brand: `BrandGradient`, `Glow`, `BrandMark` (the mark, violet or white), `AppBadge` (mark on a glowing
  gradient squircle), `Eyebrow` (dot + mono label).

Screen patterns: transparent `ScreenHeader` with a serif title over a `Glow`; lists on `background`
with the selected row lifted onto `surface`; the composer is a floating pill with a gradient send
button; bubbles are white cards with a 6px tail corner and mono timestamps.

## Icon and mark

The mark is a folder whose bottom-left corner becomes a chat-bubble tail, with two message lines
cut out: a drive you talk to. White on the violet→indigo gradient for the app icon.

- `assets/brand/mark.svg`: the glyph (100×100 grid).
- `assets/brand/icon.svg`: full-bleed app icon (iOS/Android `icon.png`).
- `assets/brand/icon-rounded.svg`: rounded square with margin (desktop, favicon, splash).
- Android adaptive icon: `android-background.svg` + `android-foreground.svg` (glyph inside the safe zone),
  monochrome = foreground.

Regenerate PNGs with `rsvg-convert` (see the commands in the commit that added them), and desktop
icons with `cd apps/desktop && bunx tauri icon ../app/assets/brand/rounded-1024.png` (delete the
`android/` and `ios/` folders it also creates).
