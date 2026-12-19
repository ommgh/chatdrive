// In-memory ChatDriveClient with seed data, for UI work (EXPO_PUBLIC_FAKE_BACKEND=1).
import type {
  Blob,
  ChangeListener,
  Chat,
  ChatDriveClient,
  ChatSummary,
  Id,
  Item,
  ItemKind,
  LinkMeta,
  LocalFileRecord,
  NewBlobInput,
  SearchResult,
  SyncStatus,
  SyncTable,
} from "@chatdrive/core";

let seq = 0;
/** Time-ordered uuid-looking id (no crypto needed). */
export function fakeId(at = Date.now()): string {
  seq = (seq + 1) % 0xffff;
  const hex = at.toString(16).padStart(12, "0") + seq.toString(16).padStart(4, "0");
  const rand = Array.from({ length: 16 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
  const h = (hex + rand).slice(0, 32);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-7${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const USER = "fake-user";

const now = Date.now();
function ago(days: number, h = 12, m = 0): string {
  const d = new Date(now - days * 86400000);
  d.setHours(h, m, Math.floor(Math.random() * 59), 0);
  return d.toISOString();
}

/** Where each blob's bytes can be seen (the fake FilesService reads this). */
export const fakeBlobUris = new Map<Id, { original: string; thumb?: string }>();

export class FakeClient implements ChatDriveClient {
  readonly userId = USER;
  readonly clientId = "fake-client";
  private chats = new Map<Id, Chat>();
  private items = new Map<Id, Item>();
  private blobs = new Map<Id, Blob>();
  private localFiles = new Map<Id, LocalFileRecord>();
  private changeListeners = new Set<ChangeListener>();
  private statusListeners = new Set<(s: SyncStatus) => void>();
  private status: SyncStatus = {
    state: "idle",
    pending: 0,
    connected: true,
    initialSync: false,
    lastSyncedAt: Date.now(),
    error: null,
  };
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  deviceName = "This browser";

  constructor() {
    seed(this);
  }

  // -- lifecycle -------------------------------------------------------------
  async start() {}
  stop() {}
  async syncNow() {
    this.setStatus({ state: "syncing" });
    await delay(500);
    this.setStatus({ state: "idle", pending: 0, lastSyncedAt: Date.now() });
  }
  setActive() {}
  setOnline(online: boolean) {
    this.setStatus({ state: online ? "idle" : "offline", connected: online });
  }

  onChange(listener: ChangeListener) {
    this.changeListeners.add(listener);
    return () => void this.changeListeners.delete(listener);
  }
  onStatus(listener: (s: SyncStatus) => void) {
    this.statusListeners.add(listener);
    return () => void this.statusListeners.delete(listener);
  }
  getStatus() {
    return this.status;
  }

  private setStatus(patch: Partial<SyncStatus>) {
    this.status = { ...this.status, ...patch };
    for (const l of this.statusListeners) l(this.status);
  }

  emit(tables: SyncTable[]) {
    for (const l of this.changeListeners) l(tables);
  }

  /** Pretend the write is pushed a moment later. */
  private wrote(tables: SyncTable[]) {
    this.emit(tables);
    this.setStatus({ state: "syncing", pending: this.status.pending + 1 });
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = setTimeout(() => this.setStatus({ state: "idle", pending: 0, lastSyncedAt: Date.now() }), 700);
  }

  // -- seeding helpers (used by seed()) ---------------------------------------
  _putChat(c: Partial<Chat> & { title: string }): Chat {
    const at = c.created_at ?? new Date().toISOString();
    const chat: Chat = {
      id: fakeId(Date.parse(at)),
      user_id: USER,
      emoji: null,
      color: null,
      pinned: false,
      sort_key: "a0",
      version: 1,
      created_at: at,
      updated_at: at,
      deleted_at: null,
      ...c,
    };
    this.chats.set(chat.id, chat);
    return chat;
  }
  _putItem(i: Partial<Item> & { chat_id: Id; kind: ItemKind }): Item {
    const at = i.created_at ?? new Date().toISOString();
    const item: Item = {
      id: fakeId(Date.parse(at)),
      user_id: USER,
      text: null,
      meta: null,
      blob_id: null,
      reply_to_id: null,
      starred: false,
      device_id: null,
      version: 1,
      created_at: at,
      updated_at: at,
      deleted_at: null,
      ...i,
    };
    this.items.set(item.id, item);
    return item;
  }
  _putBlob(b: Partial<Blob> & { mime: string; size: number }, uri?: { original: string; thumb?: string }): Blob {
    const at = b.created_at ?? new Date().toISOString();
    const blob: Blob = {
      id: fakeId(Date.parse(at)),
      user_id: USER,
      sha256: fakeId().replace(/-/g, ""),
      r2_key: "",
      width: null,
      height: null,
      duration_ms: null,
      thumb_r2_key: null,
      status: "ready",
      version: 1,
      created_at: at,
      updated_at: at,
      ...b,
    };
    this.blobs.set(blob.id, blob);
    if (uri) fakeBlobUris.set(blob.id, uri);
    return blob;
  }
  _setBlobStatus(id: Id, status: Blob["status"]) {
    const b = this.blobs.get(id);
    if (b) {
      this.blobs.set(id, { ...b, status, updated_at: new Date().toISOString() });
      this.emit(["blobs"]);
    }
  }

  // -- writes ---------------------------------------------------------------
  async createChat(input: { title: string; emoji?: string | null; color?: string | null }) {
    const chat = this._putChat({ title: input.title, emoji: input.emoji ?? null, color: input.color ?? null });
    this.wrote(["chats"]);
    return chat;
  }
  async updateChat(id: Id, patch: Partial<Pick<Chat, "title" | "emoji" | "color" | "pinned" | "sort_key">>) {
    const c = this.chats.get(id);
    if (!c) return;
    this.chats.set(id, { ...c, ...patch, updated_at: new Date().toISOString() });
    this.wrote(["chats"]);
  }
  async deleteChat(id: Id) {
    const c = this.chats.get(id);
    if (!c) return;
    const at = new Date().toISOString();
    this.chats.set(id, { ...c, deleted_at: at });
    for (const it of this.items.values()) if (it.chat_id === id) this.items.set(it.id, { ...it, deleted_at: at });
    this.wrote(["chats", "items"]);
  }
  async sendText(chatId: Id, text: string, opts?: { replyToId?: Id | null }) {
    const trimmed = text.trim();
    const isUrl = /^https?:\/\/\S+$/i.test(trimmed);
    const item = this._putItem({
      chat_id: chatId,
      kind: isUrl ? "link" : "text",
      text: isUrl ? null : text,
      meta: isUrl ? { url: trimmed } : null,
      reply_to_id: opts?.replyToId ?? null,
      device_id: this.deviceName,
    });
    this.wrote(["items"]);
    if (isUrl) {
      // Pretend the server unfurled it.
      setTimeout(() => {
        const cur = this.items.get(item.id);
        if (!cur || cur.deleted_at) return;
        let host = trimmed;
        try {
          host = new URL(trimmed).host.replace(/^www\./, "");
        } catch {}
        const img = this._putBlob(
          { mime: "image/jpeg", size: 48000, width: 1200, height: 630 },
          { original: `https://picsum.photos/seed/${encodeURIComponent(host)}/1200/630` },
        );
        const meta: LinkMeta = {
          url: trimmed,
          title: `${host[0]?.toUpperCase() ?? ""}${host.slice(1)}`,
          description: "Preview fetched by the server a moment after sending.",
          site_name: host,
          image_blob_id: img.id,
        };
        this.items.set(item.id, { ...cur, meta: meta as unknown as Record<string, unknown>, updated_at: new Date().toISOString() });
        this.emit(["items", "blobs"]);
      }, 900);
    }
    return item;
  }
  async addBlobItem(input: NewBlobInput) {
    const blob = this._putBlob({
      mime: input.mime,
      size: input.size,
      width: input.width ?? null,
      height: input.height ?? null,
      duration_ms: input.duration_ms ?? null,
      status: "pending",
    });
    const item = this._putItem({
      chat_id: input.chatId,
      kind: input.kind,
      text: input.caption ?? null,
      meta: { filename: input.filename },
      blob_id: blob.id,
      device_id: this.deviceName,
    });
    this.wrote(["items", "blobs"]);
    return { item, blob, blobIsNew: true };
  }
  async updateItem(id: Id, patch: Partial<Pick<Item, "text" | "starred" | "chat_id">>) {
    const it = this.items.get(id);
    if (!it) return;
    this.items.set(id, { ...it, ...patch, updated_at: new Date().toISOString() });
    this.wrote(["items"]);
  }
  async deleteItem(id: Id) {
    const it = this.items.get(id);
    if (!it) return;
    this.items.set(id, { ...it, deleted_at: new Date().toISOString() });
    this.wrote(["items"]);
  }

  // -- reads ----------------------------------------------------------------
  private liveItems(): Item[] {
    return [...this.items.values()]
      .filter((i) => !i.deleted_at && !this.chats.get(i.chat_id)?.deleted_at)
      .sort((a, b) => (a.created_at === b.created_at ? (a.id < b.id ? 1 : -1) : a.created_at < b.created_at ? 1 : -1));
  }
  private page(items: Item[], opts?: { before?: Id; limit?: number }): Item[] {
    let list = items;
    if (opts?.before) {
      const i = list.findIndex((x) => x.id === opts.before);
      list = i >= 0 ? list.slice(i + 1) : list;
    }
    return list.slice(0, opts?.limit ?? 50);
  }
  async listChats(): Promise<ChatSummary[]> {
    await tick();
    const items = this.liveItems();
    return [...this.chats.values()]
      .filter((c) => !c.deleted_at)
      .map((c) => {
        const mine = items.filter((i) => i.chat_id === c.id);
        const last = mine[0] ?? null;
        return {
          ...c,
          item_count: mine.length,
          last_item: last ? { id: last.id, kind: last.kind, text: last.text, meta: last.meta, created_at: last.created_at } : null,
          last_activity_at: last?.created_at ?? c.created_at,
        };
      });
  }
  async getChat(id: Id) {
    const c = this.chats.get(id);
    return c && !c.deleted_at ? c : null;
  }
  async listItems(chatId: Id, opts?: { before?: Id; limit?: number }) {
    await tick();
    return this.page(
      this.liveItems().filter((i) => i.chat_id === chatId),
      opts,
    );
  }
  async getItem(id: Id) {
    const i = this.items.get(id);
    return i && !i.deleted_at ? i : null;
  }
  async getBlob(id: Id) {
    return this.blobs.get(id) ?? null;
  }
  async listItemsByKind(kinds: ItemKind[], opts?: { before?: Id; limit?: number }) {
    await tick();
    return this.page(
      this.liveItems().filter((i) => kinds.includes(i.kind)),
      opts,
    );
  }
  async listStarred(opts?: { before?: Id; limit?: number }) {
    await tick();
    return this.page(
      this.liveItems().filter((i) => i.starred),
      opts,
    );
  }
  async search(query: string, opts?: { kinds?: ItemKind[]; chatId?: Id; limit?: number }): Promise<SearchResult[]> {
    await tick();
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return [];
    const out: SearchResult[] = [];
    for (const item of this.liveItems()) {
      if (opts?.kinds && !opts.kinds.includes(item.kind)) continue;
      if (opts?.chatId && item.chat_id !== opts.chatId) continue;
      const m = (item.meta ?? {}) as Record<string, unknown>;
      const hay = [item.text, m.title, m.description, m.url, m.filename].filter((x): x is string => typeof x === "string").join(" · ");
      const lower = hay.toLowerCase();
      if (!terms.every((t) => lower.includes(t))) continue;
      const chat = this.chats.get(item.chat_id)!;
      out.push({ item, chat: { id: chat.id, title: chat.title, emoji: chat.emoji, color: chat.color }, snippet: snippet(hay, terms) });
      if (out.length >= (opts?.limit ?? 50)) break;
    }
    return out;
  }

  // -- local files ------------------------------------------------------------
  async setLocalFile(blobId: Id, file: { uri: string; thumbUri?: string | null; needsUpload: boolean }) {
    this.localFiles.set(blobId, {
      blob_id: blobId,
      uri: file.uri,
      thumb_uri: file.thumbUri ?? null,
      original_uploaded: !file.needsUpload,
      thumb_uploaded: !file.needsUpload || !file.thumbUri,
      attempts: 0,
      last_error: null,
    });
  }
  async getLocalFile(blobId: Id) {
    return this.localFiles.get(blobId) ?? null;
  }
  async updateLocalFile(blobId: Id, patch: Partial<LocalFileRecord>) {
    const f = this.localFiles.get(blobId);
    if (f) this.localFiles.set(blobId, { ...f, ...patch });
  }
  async listPendingUploads() {
    const out: Array<{ blob: Blob; file: LocalFileRecord }> = [];
    for (const f of this.localFiles.values()) {
      const blob = this.blobs.get(f.blob_id);
      if (blob && (!f.original_uploaded || !f.thumb_uploaded)) out.push({ blob, file: f });
    }
    return out;
  }
  async wipe() {
    this.chats.clear();
    this.items.clear();
    this.blobs.clear();
    this.localFiles.clear();
    this.emit(["chats", "items", "blobs"]);
  }
}

function snippet(hay: string, terms: string[]): string {
  const lower = hay.toLowerCase();
  const first = Math.min(...terms.map((t) => lower.indexOf(t)).filter((i) => i >= 0));
  const start = Math.max(0, first - 40);
  let s = (start > 0 ? "…" : "") + hay.slice(start, start + 160) + (start + 160 < hay.length ? "…" : "");
  for (const t of terms) {
    s = s.replace(new RegExp(`(${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "gi"), "[[$1]]");
  }
  return s;
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tick = () => Promise.resolve();

// ---------------------------------------------------------------------------
// Seed data
// ---------------------------------------------------------------------------

/** Blob id of a seeded image whose "upload" the fake FilesService animates on start. */
export let seededUploadingBlob: Id | null = null;

function seed(c: FakeClient) {
  const pic = (id: number, w: number, h: number) => ({
    original: `https://picsum.photos/id/${id}/${w}/${h}`,
    thumb: `https://picsum.photos/id/${id}/${Math.round(w / 3)}/${Math.round(h / 3)}`,
  });
  const image = (chat: Chat, at: string, id: number, w: number, h: number, extra?: Partial<Item>) => {
    const b = c._putBlob({ mime: "image/jpeg", size: 1_400_000 + id * 1000, width: w, height: h, created_at: at }, pic(id, w, h));
    return c._putItem({ chat_id: chat.id, kind: "image", blob_id: b.id, created_at: at, meta: { filename: `IMG_${2000 + id}.jpg` }, ...extra });
  };
  const file = (chat: Chat, at: string, filename: string, mime: string, size: number, extra?: Partial<Item>, blobExtra?: Partial<Blob>) => {
    const b = c._putBlob({ mime, size, created_at: at, ...blobExtra }, { original: "https://example.com/" + encodeURIComponent(filename) });
    const kind: ItemKind = mime.startsWith("video/") ? "video" : mime.startsWith("audio/") ? "audio" : "file";
    return c._putItem({ chat_id: chat.id, kind, blob_id: b.id, created_at: at, meta: { filename }, ...extra });
  };
  const link = (chat: Chat, at: string, meta: Omit<LinkMeta, "image_blob_id"> & { img?: number }, extra?: Partial<Item>) => {
    let image_blob_id: Id | undefined;
    if (meta.img != null) {
      image_blob_id = c._putBlob({ mime: "image/jpeg", size: 60000, width: 1200, height: 630, created_at: at }, pic(meta.img, 1200, 630)).id;
    }
    const { img: _img, ...rest } = meta;
    return c._putItem({
      chat_id: chat.id,
      kind: "link",
      created_at: at,
      meta: { ...rest, ...(image_blob_id ? { image_blob_id } : {}) } as Record<string, unknown>,
      ...extra,
    });
  };
  const text = (chat: Chat, at: string, t: string, extra?: Partial<Item>) =>
    c._putItem({ chat_id: chat.id, kind: "text", text: t, created_at: at, ...extra });

  const phone = { device_id: "Pixel 8" };
  const laptop = { device_id: "MacBook Air" };

  const links = c._putChat({ title: "Saved links", emoji: "🔗", color: "#0E7A72", pinned: true, created_at: ago(40) });
  const docs = c._putChat({ title: "Docs", emoji: "📄", color: "#4F46E5", pinned: true, created_at: ago(60) });
  const goa = c._putChat({ title: "Trip to Goa", emoji: "✈️", color: "#0284C7", created_at: ago(20) });
  const recipes = c._putChat({ title: "Recipes", emoji: "🍳", color: "#EA580C", created_at: ago(50) });
  const reels = c._putChat({ title: "Reels to watch", emoji: "🎬", color: "#DB2777", created_at: ago(30) });
  const ideas = c._putChat({ title: "Ideas", emoji: "💡", color: "#CA8A04", created_at: ago(70) });
  const work = c._putChat({ title: "Work", emoji: null, color: "#475569", created_at: ago(15) });
  c._putChat({ title: "Music", emoji: "🎵", color: "#7C3AED", created_at: ago(2) });

  // Saved links
  link(links, ago(6, 9, 12), {
    url: "https://docs.expo.dev/router/introduction/",
    title: "Introduction to Expo Router",
    description: "Expo Router is a file-based router for React Native and web applications.",
    site_name: "Expo Documentation",
    img: 0,
  }, laptop);
  link(links, ago(3, 18, 40), {
    url: "https://developers.cloudflare.com/r2/pricing/",
    title: "R2 pricing · Cloudflare R2 docs",
    description: "R2 charges based on the total volume of data stored, along with operations. Egress is free.",
    site_name: "Cloudflare Docs",
    img: 180,
  }, { ...laptop, starred: true });
  text(links, ago(3, 18, 41), "Read later: compare with S3 + CloudFront egress for the media pipeline", laptop);
  link(links, ago(1, 8, 5), {
    url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    title: "How SQLite is tested — a deep dive",
    description: "An hour-long talk about why SQLite is one of the most reliable pieces of software.",
    site_name: "YouTube",
    img: 1,
  }, phone);
  link(links, ago(0, 10, 2), { url: "https://news.ycombinator.com/item?id=4242424" }, phone);

  // Docs
  file(docs, ago(30, 11, 0), "Passport scan.pdf", "application/pdf", 2_210_000, { ...phone, starred: true });
  file(docs, ago(12, 16, 20), "Rent agreement 2026.pdf", "application/pdf", 840_000, laptop);
  file(docs, ago(5, 21, 3), "Resume – Om.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", 96_000, laptop);
  text(docs, ago(5, 21, 4), "Updated resume with the Chat Drive project 👆", laptop);
  file(docs, ago(1, 9, 30), "Electricity bill Nov.pdf", "application/pdf", 312_000, { ...phone, text: "Paid on 3 Dec" });

  // Trip to Goa
  text(goa, ago(9, 20, 15), "Flight PNR: X7K2LQ\nDep 06:40 BOM → GOI, seat 14C", { ...phone, starred: true });
  file(goa, ago(9, 20, 16), "Boarding pass.pdf", "application/pdf", 180_000, phone);
  image(goa, ago(4, 17, 2), 1015, 1600, 1067, phone);
  image(goa, ago(4, 17, 3), 1016, 1200, 1600, { ...phone, text: "Sunset at Palolem 🌅" });
  image(goa, ago(4, 17, 4), 1018, 1600, 1000, phone);
  file(goa, ago(4, 19, 0), "Voice note.m4a", "audio/mp4", 420_000, phone, { duration_ms: 34_000 });
  file(goa, ago(3, 12, 30), "Beach drone.mp4", "video/mp4", 84_000_000, phone, { width: 1920, height: 1080, duration_ms: 72_000 });
  const up = image(goa, ago(0, 9, 58), 1039, 1600, 1067, { device_id: "This browser" });
  seededUploadingBlob = up.blob_id;

  // Recipes
  text(
    recipes,
    ago(14, 19, 45),
    "Dal tadka\n- 1 cup toor dal, pressure cook 3 whistles\n- Tadka: ghee, jeera, garlic, dry red chilli, hing\n- Finish with kasuri methi + lemon",
    phone,
  );
  image(recipes, ago(14, 20, 30), 292, 1400, 1000, phone);
  link(recipes, ago(2, 13, 0), {
    url: "https://www.seriouseats.com/the-food-lab-best-chocolate-chip-cookie-recipe",
    title: "The Food Lab's Best Chocolate Chip Cookies",
    description: "Brown butter, rest the dough overnight, and other science-backed tweaks.",
    site_name: "Serious Eats",
    img: 312,
  }, phone);

  // Reels
  link(reels, ago(7, 23, 10), {
    url: "https://www.instagram.com/reel/C0abcdefgh/",
    title: "Instagram reel by @streetfoodindia",
    description: "Best vada pav in Mumbai? 🔥",
    site_name: "Instagram",
    img: 429,
  }, phone);
  link(reels, ago(1, 22, 47), {
    url: "https://youtu.be/abcdEFGhijk",
    title: "I built a sync engine in a weekend",
    site_name: "YouTube",
    img: 160,
  }, phone);

  // Ideas
  text(ideas, ago(25, 7, 30), "App idea: a drive that feels like WhatsApp 'message yourself' but with folders → Chat Drive", laptop);
  text(ideas, ago(10, 23, 55), "Global hotkey on desktop to send clipboard into a chat. Like Pushbullet.", laptop);
  text(ideas, ago(0, 8, 20), "Views by type across all chats: all links, all photos, all PDFs. https://example.com/notes", phone);

  // Work
  text(work, ago(2, 10, 0), "Standup notes: ship sync push/pull, then the upload queue", laptop);
  file(work, ago(2, 10, 5), "Q4 roadmap.key", "application/x-iwork-keynote-sffkey", 5_600_000, laptop);
}
