// Extracts link-preview fields from an HTML page with HTMLRewriter (in Workers and in bun).
// Priority: Open Graph, then Twitter cards, then plain <title>/<meta name=description>.

export interface PagePreview {
  title?: string;
  description?: string;
  site_name?: string;
  /** Absolute URL of the preview image (not yet copied to R2). */
  image_url?: string;
  favicon_url?: string;
}

const LIMITS = { title: 300, description: 600, site_name: 100 } as const;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…", mdash: "—", ndash: "–",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»", middot: "·", bull: "•",
  copy: "©", reg: "®", trade: "™", euro: "€", pound: "£", yen: "¥", times: "×", deg: "°",
};

/** HTMLRewriter hands back attribute values and text with entities still encoded. */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return NAMED_ENTITIES[e.toLowerCase()] ?? m;
  });
}

function clean(s: string | undefined, max: number): string | undefined {
  if (!s) return undefined;
  const t = decodeEntities(s).replace(/\s+/g, " ").trim();
  if (!t) return undefined;
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

function absolute(href: string | undefined, base: string): string | undefined {
  if (!href) return undefined;
  try {
    const u = new URL(decodeEntities(href.trim()), base);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Parse an HTML page. `pageUrl` is the final URL after redirects (relative links resolve
 * against it, or against <base href>). `html` may be a Response (streamed) or a string.
 */
export async function parseHtml(html: Response | string, pageUrl: string): Promise<PagePreview> {
  const meta = new Map<string, string>();
  const icons: { rel: string; href: string }[] = [];
  let base = pageUrl;
  let title = "";
  let titleDone = false;
  let inTitle = false;

  const rewriter = new HTMLRewriter()
    .on("meta", {
      element(el) {
        const key = (el.getAttribute("property") ?? el.getAttribute("name") ?? el.getAttribute("itemprop") ?? "").trim().toLowerCase();
        const content = el.getAttribute("content");
        if (key && content != null && !meta.has(key)) meta.set(key, content);
      },
    })
    .on("link", {
      element(el) {
        const rel = (el.getAttribute("rel") ?? "").toLowerCase();
        const href = el.getAttribute("href");
        if (href && /(^|\s)(icon|apple-touch-icon)(\s|$)/.test(rel)) icons.push({ rel, href });
      },
    })
    .on("base", {
      element(el) {
        const href = el.getAttribute("href");
        const abs = absolute(href ?? undefined, pageUrl);
        if (abs) base = abs;
      },
    })
    .on("title", {
      element(el) {
        if (titleDone) return;
        inTitle = true;
        el.onEndTag(() => {
          inTitle = false;
          titleDone = true;
        });
      },
      text(t) {
        if (inTitle && !titleDone && title.length < 2000) title += t.text;
      },
    });

  const res = typeof html === "string" ? new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } }) : html;
  // Drain the transformed stream; the handlers do the work.
  await rewriter.transform(res).arrayBuffer();

  const m = (...keys: string[]) => {
    for (const k of keys) {
      const v = meta.get(k);
      if (v && v.trim()) return v;
    }
    return undefined;
  };

  const icon =
    icons.find((i) => /(^|\s)icon(\s|$)/.test(i.rel) && !i.rel.includes("mask")) ?? icons.find((i) => i.rel.includes("apple-touch-icon"));

  const out: PagePreview = {};
  const t = clean(m("og:title", "twitter:title") ?? title, LIMITS.title);
  if (t) out.title = t;
  const d = clean(m("og:description", "twitter:description", "description"), LIMITS.description);
  if (d) out.description = d;
  const s = clean(m("og:site_name", "application-name", "apple-mobile-web-app-title"), LIMITS.site_name);
  if (s) out.site_name = s;
  const img = absolute(m("og:image:secure_url", "og:image:url", "og:image", "twitter:image", "twitter:image:src", "image"), base);
  if (img) out.image_url = img;
  out.favicon_url = absolute(icon?.href, base) ?? new URL("/favicon.ico", pageUrl).toString();
  return out;
}
