# Chat Drive: the idea

## One line

A personal drive with a chat interface. You create chats (folders) and send them anything: text, links, photos, videos, files. Everything syncs between your phone and your computers.

## Where it comes from

Google Drive's interface feels heavy for everyday "keep this for later" saving. What many people actually do, especially in India, is use WhatsApp as storage:

1. First, a WhatsApp group with only yourself in it, where you send notes, links, photos, documents, and reels you want to see again. When it got messy, people made a second and third group.
2. Then WhatsApp added **Message Yourself**, which made this official.
3. It also doubles as a **phone ↔ laptop bridge**: put something in your self-chat on the phone and open it on WhatsApp Web or Desktop, or the other way round.

Chat Drive is a dedicated app for this habit: the speed of a chat with the organisation of a drive.

## Core experience

- **Chats are folders.** Make as many as you like ("Docs", "Recipes", "Reels to watch", "Work links"), with an emoji or colour, and pin the important ones.
- **Sending is saving.** Type, paste, drag and drop, or share from any app. On mobile, sharing from Instagram, YouTube, or the browser takes two taps into a chosen chat.
- **Everything syncs, fast.** Something sent from the phone appears on the laptop within about a second, and it works offline.
- **Drive behaviour, not chat behaviour.** Media stays in original quality with no compression, large files are fine, and on desktop you can save a file to disk as a real file.
- **Find things again.** Search across all chats, plus views by type ("all links", "all PDFs", "all photos") that span every chat.
- **Platforms:** Android, iOS, Windows, macOS, Linux, and web.

## Research (December 2026)

**Is the need real?** Yes, and not only in India.

- Reddit is full of it: r/LifeProTips' "make a WhatsApp group with just yourself", r/whatsapp's "Am I the only one who messages myself?", and several r/ProductivityApps threads about texting yourself notes.
- WhatsApp built Message Yourself because people were already making one-person groups.
- Telegram's Saved Messages gets used as free unlimited cloud storage, and users file feature requests for folders inside it.

**Competitors:**

| Product | Notes |
|---|---|
| Telegram Saved Messages | Free, unlimited, every platform including Linux, with hashtags. The biggest real competitor: free and good enough. |
| WhatsApp Message Yourself | Everyone's default. No folders, compresses media, weak desktop file handling. |
| Memory Chat (memorychat.app) | Closest to this idea: chat-style, offline-first SQLite, end-to-end encrypted, on iOS, Android, macOS, Windows and web, with "Memory Boxes". Free tier gives 100 MB; $3.99/month gives 5 GB; $9.99/month gives 30 GB. Its site claims a 4.8 rating from 10k reviews (not verified). |
| Luckynote | "Message yourself" app on web, iOS and Android since 2021. Still alive, moving toward AI. |
| SelfThread, Talk to Yourself, Notenger, sndmyself | Small indie chat-notes apps. |
| Duncan | A bot that organises what you dump into WhatsApp. |
| Snapr, Dump, Thinglo, mymind | Nearby category: AI "save anything" apps. |

**Gaps still open, and where Chat Drive can differ:**

- Drive features: original-quality media, large files, saving to the desktop as real files.
- A **Linux** desktop app (most competitors skip it).
- The fastest possible share-sheet capture into a specific chat.
- Views by type that span every chat.
- A desktop tray app with a global hotkey for sending (a phone ↔ laptop handoff tool, like Pushbullet).

## Rating

| Lens | Score | Why |
|---|---|---|
| As a side project | **8.5 / 10** | Used every day. Real engineering in sync, offline-first, media pipelines, and four platforms. Running cost close to $0. |
| As a business | **4.5 / 10** | Crowded, free competitors (WhatsApp, Telegram), low willingness to pay, storage costs grow with users. |
| **Overall** | **6.5 / 10** | Worth building. Build it for yourself first; treat it as a startup only if one gap above becomes a clear angle. |

## Scope

**v0.1 (MVP)**
- Sign in (Neon Auth)
- Create, rename, pin and delete chats
- Send text, links (with previews), photos and files
- Phone ↔ desktop ↔ web sync, offline-first
- Mobile share sheet into a chosen chat
- Search across chats

**v0.2**
- Video and voice notes
- Desktop tray icon with a global hotkey for quick send
- Starred items, plus "all links" and "all media" views across chats
- Reply to an item and forward between chats

**Later**
- AI auto-tagging and semantic search ("that recipe reel")
- Reminders on items
- Shared chats with other people
- Optional end-to-end encryption
- Import from a WhatsApp or Telegram chat export
