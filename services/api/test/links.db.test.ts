import { blobIdFor, blobR2Key, uuidv7 } from "@chatdrive/core";
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { query } from "../src/db";
import { unfurlItems } from "../src/links/unfurl";

const PNG_1X1 = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0),
);

function fakeFetch(routes: Record<string, () => Response>) {
  const calls: { url: string }[] = [];
  const fn = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url });
    return routes[url]?.() ?? new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { fn, calls };
}

// unfurlItems against the Neon "test" branch, with a fake fetch and an in-memory R2 binding.
const DB = process.env.TEST_DATABASE_URL;
setDefaultTimeout(60_000);

describe.skipIf(!DB)("unfurlItems (Neon test branch)", () => {
  const user = `test_${uuidv7()}`;
  const objects = new Map<string, { bytes: Uint8Array; contentType?: string }>();
  const pokes: number[] = [];
  const env = {
    DATABASE_URL: DB!,
    BLOBS: {
      put: async (key: string, bytes: Uint8Array, o?: { httpMetadata?: { contentType?: string } }) =>
        void objects.set(key, { bytes, contentType: o?.httpMetadata?.contentType }),
    },
    USER_SYNC: { idFromName: (n: string) => n, get: () => ({ poke: async (v: number) => void pokes.push(v) }) },
  } as unknown as Env;

  afterAll(async () => {
    await query(env, "delete from items where user_id = $1", [user]);
    await query(env, "delete from blobs where user_id = $1", [user]);
    await query(env, "delete from chats where user_id = $1", [user]);
    await query(env, "delete from sync_users where user_id = $1", [user]);
  });

  test("writes the preview into meta, copies the image into R2, pokes once", async () => {
    const chatId = uuidv7();
    await query(env, "insert into chats (id, user_id, title, sort_key) values ($1, $2, 'Links', 'a0')", [chatId, user]);
    const ok = uuidv7();
    const broken = uuidv7();
    const text = uuidv7();
    const ins = "insert into items (id, user_id, chat_id, kind, text, meta) values ($1, $2, $3, $4, $5, $6::jsonb)";
    await query(env, ins, [ok, user, chatId, "link", "look", JSON.stringify({ url: "https://site.example/post", note: "keep me" })]);
    await query(env, ins, [broken, user, chatId, "link", null, JSON.stringify({ url: "http://127.0.0.1/admin" })]);
    await query(env, ins, [text, user, chatId, "text", "hi", JSON.stringify({ url: "https://site.example/post" })]);

    const f = fakeFetch({
      "https://site.example/post": () =>
        new Response(
          `<html><head><title>Fallback</title><meta property="og:title" content="A post">
           <meta property="og:description" content="About things"><meta property="og:site_name" content="Site">
           <meta property="og:image" content="https://cdn.site.example/card.png"><link rel="icon" href="/fav.png"></head></html>`,
          { headers: { "content-type": "text/html" } },
        ),
      "https://cdn.site.example/card.png": () => new Response(PNG_1X1, { headers: { "content-type": "image/png" } }),
    });

    await unfurlItems(env, user, [ok, broken, text, "not-a-uuid"], { fetch: f.fn });

    const sha = new Bun.CryptoHasher("sha256").update(PNG_1X1).digest("hex");
    const blobId = blobIdFor(user, sha);
    const [item] = await query<{ meta: Record<string, unknown>; version: string }>(env, "select meta, version from items where id = $1", [ok]);
    expect(item!.meta).toEqual({
      url: "https://site.example/post",
      note: "keep me",
      title: "A post",
      description: "About things",
      site_name: "Site",
      favicon_url: "https://site.example/fav.png",
      image_blob_id: blobId,
    });
    const [blob] = await query<Record<string, unknown>>(env, "select * from blobs where id = $1", [blobId]);
    expect(blob).toMatchObject({ user_id: user, sha256: sha, r2_key: blobR2Key(user, sha), mime: "image/png", status: "ready", width: 1, height: 1 });
    expect(Number(blob!.size)).toBe(PNG_1X1.byteLength);
    expect(objects.get(blobR2Key(user, sha))?.contentType).toBe("image/png");

    // The private-address link and the text item were left alone; nothing was fetched for them.
    const [b] = await query<{ meta: Record<string, unknown> }>(env, "select meta from items where id = $1", [broken]);
    expect(b!.meta).toEqual({ url: "http://127.0.0.1/admin" });
    expect(f.calls.map((c) => c.url)).toEqual(["https://site.example/post", "https://cdn.site.example/card.png"]);

    expect(pokes).toEqual([Number(item!.version)]);

    // Running again is a no-op (already has a title).
    await unfurlItems(env, user, [ok], { fetch: f.fn });
    expect(pokes.length).toBe(1);
  });

  test("never throws, even when the database is unreachable", async () => {
    const badEnv = { ...env, DATABASE_URL: "postgres://nobody:nothing@127.0.0.1:1/none" } as Env;
    const orig = console.error;
    console.error = () => {};
    try {
      await expect(unfurlItems(badEnv, user, [uuidv7()])).resolves.toBeUndefined();
    } finally {
      console.error = orig;
    }
  });
});
