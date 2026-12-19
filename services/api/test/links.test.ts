import { describe, expect, test } from "bun:test";
import { sniffImage } from "../src/links/image";
import { decodeEntities, parseHtml } from "../src/links/parse";
import { blockedReason } from "../src/links/ssrf";
import { fetchImage, fetchPreview } from "../src/links/unfurl";

const PNG_1X1 = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="),
  (c) => c.charCodeAt(0),
);

/** A fake fetch serving fixed responses by URL, recording requests. */
function fakeFetch(routes: Record<string, () => Response>) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init });
    const route = routes[url];
    return route ? route() : new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { fn, calls };
}

const html = (body: string, headers: Record<string, string> = {}) => () =>
  new Response(body, { headers: { "content-type": "text/html; charset=utf-8", ...headers } });

describe("ssrf guard", () => {
  test("allows ordinary public URLs", () => {
    for (const u of ["https://example.com/", "http://news.ycombinator.com/item?id=1", "https://1.1.1.1/", "https://[2606:4700:4700::1111]/"]) {
      expect(blockedReason(u)).toBeNull();
    }
  });
  test("blocks schemes, ports, credentials, local names and private IPs", () => {
    const blocked = [
      "ftp://example.com/",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "https://example.com:8443/",
      "http://example.com:22/",
      "https://user:pw@example.com/",
      "http://localhost/",
      "http://foo.localhost/",
      "http://printer.local/",
      "http://metadata.google.internal/",
      "http://intranet/",
      "http://127.0.0.1/",
      "http://0x7f.1/",
      "http://2130706433/",
      "http://10.1.2.3/",
      "http://172.16.0.1/",
      "http://172.31.255.255/",
      "http://192.168.1.1/",
      "http://169.254.169.254/latest/meta-data/",
      "http://100.64.0.1/",
      "http://0.0.0.0/",
      "http://224.0.0.1/",
      "http://[::1]/",
      "http://[::]/",
      "http://[fe80::1]/",
      "http://[fc00::1]/",
      "http://[fd12:3456::1]/",
      "http://[::ffff:127.0.0.1]/",
      "http://[::ffff:10.0.0.1]/",
      "http://[64:ff9b::a00:1]/",
      "http://[2001:db8::1]/",
      "not a url",
    ];
    for (const u of blocked) expect([u, blockedReason(u)]).not.toEqual([u, null]);
  });
  test("explicit default port is fine", () => {
    expect(blockedReason("https://example.com:443/")).toBeNull();
    expect(blockedReason("http://example.com:80/")).toBeNull();
  });
});

describe("html parser", () => {
  test("prefers Open Graph, resolves relative URLs, decodes entities", async () => {
    const page = `<!doctype html><html><head>
      <title>Plain &amp; title</title>
      <meta name="description" content="plain description">
      <meta property="og:title" content="OG &quot;Title&quot; &#8212; &#x1F600;">
      <meta property="og:description" content="OG   description
        over lines">
      <meta property="og:site_name" content="Example Site">
      <meta property="og:image" content="/img/card.png?a=1&amp;b=2">
      <link rel="mask-icon" href="/mask.svg">
      <link rel="shortcut icon" href="favicon-32.png">
      </head><body><svg><title>not this</title></svg></body></html>`;
    const p = await parseHtml(page, "https://example.com/blog/post");
    expect(p.title).toBe('OG "Title" — 😀');
    expect(p.description).toBe("OG description over lines");
    expect(p.site_name).toBe("Example Site");
    expect(p.image_url).toBe("https://example.com/img/card.png?a=1&b=2");
    expect(p.favicon_url).toBe("https://example.com/blog/favicon-32.png");
  });

  test("falls back to twitter, then <title>/description, and /favicon.ico", async () => {
    const p = await parseHtml(
      `<html><head><title> Just a   title </title><meta name="description" content="desc">
       <meta name="twitter:image" content="https://cdn.example.net/x.jpg"></head></html>`,
      "https://example.org/a/b",
    );
    expect(p).toEqual({
      title: "Just a title",
      description: "desc",
      image_url: "https://cdn.example.net/x.jpg",
      favicon_url: "https://example.org/favicon.ico",
    });
  });

  test("honours <base href> and truncates long titles", async () => {
    const long = "x".repeat(1000);
    const p = await parseHtml(
      `<head><base href="https://static.example.com/assets/"><meta property="og:image" content="pic.webp"><title>${long}</title></head>`,
      "https://example.com/",
    );
    expect(p.image_url).toBe("https://static.example.com/assets/pic.webp");
    expect(p.title!.length).toBe(300);
    expect(p.title!.endsWith("…")).toBe(true);
  });

  test("decodeEntities leaves unknown entities alone", () => {
    expect(decodeEntities("a &bogus; b &lt;c&gt; &#39;d&#39;")).toBe("a &bogus; b <c> 'd'");
  });
});

describe("image sniffing", () => {
  test("png", () => expect(sniffImage(PNG_1X1)).toEqual({ mime: "image/png", width: 1, height: 1 }));
  test("gif", () => {
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x40, 0x01, 0xf0, 0x00, 0, 0]);
    expect(sniffImage(gif)).toEqual({ mime: "image/gif", width: 320, height: 240 });
  });
  test("jpeg SOF0", () => {
    // SOI, APP0 (len 16), SOF0 (len 17) with height 480, width 640.
    const app0 = [0xff, 0xe0, 0x00, 0x10, ...new Array(14).fill(0)];
    const sof0 = [0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x03, ...new Array(9).fill(0)];
    expect(sniffImage(new Uint8Array([0xff, 0xd8, ...app0, ...sof0]))).toEqual({ mime: "image/jpeg", width: 640, height: 480 });
  });
  test("not an image", () => expect(sniffImage(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeNull());
});

describe("fetchPreview / fetchImage", () => {
  test("follows redirects (re-checking each hop) and sends browser headers", async () => {
    const f = fakeFetch({
      "https://short.example/x": () => new Response(null, { status: 301, headers: { location: "https://www.example.com/article" } }),
      "https://www.example.com/article": html(`<meta property="og:title" content="Article"><meta property="og:image" content="/i.png">`),
    });
    const p = await fetchPreview("https://short.example/x", { fetch: f.fn });
    expect(p?.title).toBe("Article");
    expect(p?.image_url).toBe("https://www.example.com/i.png");
    expect(f.calls.length).toBe(2);
    const h = f.calls[0]!.init!.headers as Record<string, string>;
    expect(h["User-Agent"]).toContain("Mozilla/5.0");
    expect(h["Accept-Language"]).toBeTruthy();
    expect(f.calls[0]!.init!.redirect).toBe("manual");
  });

  test("refuses a redirect into a private address", async () => {
    const f = fakeFetch({
      "https://evil.example/": () => new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } }),
    });
    await expect(fetchPreview("https://evil.example/", { fetch: f.fn })).rejects.toThrow(/private address/);
    expect(f.calls.length).toBe(1);
  });

  test("stops after 3 redirects", async () => {
    const routes: Record<string, () => Response> = {};
    for (let i = 0; i < 5; i++) {
      routes[`https://r.example/${i}`] = () => new Response(null, { status: 302, headers: { location: `https://r.example/${i + 1}` } });
    }
    const f = fakeFetch(routes);
    await expect(fetchPreview("https://r.example/0", { fetch: f.fn })).rejects.toThrow(/too many redirects/);
    expect(f.calls.length).toBe(4);
  });

  test("reads at most 1 MiB of HTML", async () => {
    const head = `<head><meta property="og:title" content="Big page"></head><body>`;
    const f = fakeFetch({ "https://big.example/": html(head + "a".repeat(3 * 1024 * 1024) + `<title>late</title>`) });
    const p = await fetchPreview("https://big.example/", { fetch: f.fn });
    expect(p?.title).toBe("Big page");
  });

  test("direct image links preview as the image itself", async () => {
    const f = fakeFetch({ "https://img.example/cat%20pic.png": () => new Response(PNG_1X1, { headers: { "content-type": "image/png" } }) });
    const p = await fetchPreview("https://img.example/cat%20pic.png", { fetch: f.fn });
    expect(p).toEqual({ title: "cat pic.png", image_url: "https://img.example/cat%20pic.png" });
  });

  test("YouTube goes through oEmbed", async () => {
    const watch = "https://www.youtube.com/watch?v=dQw4w9WgXcQ";
    const f = fakeFetch({
      [`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watch)}`]: () =>
        Response.json({ title: "Never Gonna Give You Up", author_name: "Rick Astley", thumbnail_url: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg" }),
    });
    const p = await fetchPreview(watch, { fetch: f.fn });
    expect(p).toEqual({
      title: "Never Gonna Give You Up",
      description: "Rick Astley",
      site_name: "YouTube",
      image_url: "https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg",
      favicon_url: "https://www.youtube.com/favicon.ico",
    });
  });

  test("fetchImage rejects SVG, oversized and non-image bodies", async () => {
    const f = fakeFetch({
      "https://i.example/a.svg": () => new Response("<svg/>", { headers: { "content-type": "image/svg+xml" } }),
      "https://i.example/big.png": () => new Response(new Uint8Array(6 * 1024 * 1024), { headers: { "content-type": "image/png" } }),
      "https://i.example/fake.png": () => new Response("hello", { headers: { "content-type": "image/png" } }),
      "https://i.example/ok.png": () => new Response(PNG_1X1, { headers: { "content-type": "application/octet-stream" } }),
    });
    expect(await fetchImage("https://i.example/a.svg", { fetch: f.fn })).toBeNull();
    expect(await fetchImage("https://i.example/big.png", { fetch: f.fn })).toBeNull();
    expect(await fetchImage("https://i.example/fake.png", { fetch: f.fn })).toBeNull();
    const ok = await fetchImage("https://i.example/ok.png", { fetch: f.fn });
    expect(ok?.mime).toBe("image/png");
    expect(ok?.bytes.byteLength).toBe(PNG_1X1.byteLength);
  });
});

// Real network, opt in: LIVE=1 bun test test/links.test.ts
describe.skipIf(!process.env.LIVE)("live unfurl", () => {
  test("example.com", async () => {
    const p = await fetchPreview("https://example.com/");
    expect(p?.title).toContain("Example Domain");
  });
  test("youtube oembed", async () => {
    const p = await fetchPreview("https://youtu.be/dQw4w9WgXcQ");
    expect(p?.site_name).toBe("YouTube");
    expect(p?.image_url).toContain("ytimg.com");
  });
});
