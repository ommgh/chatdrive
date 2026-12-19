// Guards for server-side fetches of user-supplied URLs (link previews). Workers can't reach
// private networks anyway, but this also runs in `wrangler dev` and tests, and it keeps the
// unfurler from being pointed at anything other than an ordinary public website.
//
// Rules: http/https only, no credentials in the URL, default port only, no localhost-style
// names, no single-label hosts, and no IP literals outside public unicast space. Redirects are
// followed manually and every hop is checked again.

/** Returns null when the URL may be fetched, else the reason it may not. */
export function blockedReason(input: string | URL): string | null {
  let url: URL;
  try {
    url = typeof input === "string" ? new URL(input) : input;
  } catch {
    return "invalid url";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "scheme not allowed";
  if (url.username || url.password) return "credentials in url";
  // URL normalizes the default port (80/443) to "".
  if (url.port !== "") return "non-default port";
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return "no host";

  if (host.startsWith("[")) return ipv6Blocked(host.slice(1, -1)) ? "private address" : null;
  const v4 = parseIpv4(host);
  if (v4) return ipv4Blocked(v4) ? "private address" : null;

  if (!host.includes(".")) return "single-label host";
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".lan") ||
    host.endsWith(".home.arpa") ||
    host.endsWith(".arpa")
  ) {
    return "local host name";
  }
  return null;
}

/** WHATWG URL parsing already turns 0x7f.1, 2130706433 and friends into dotted quads. */
function parseIpv4(host: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((n) => n <= 255) ? parts : null;
}

function ipv4Blocked([a, b, c]: number[]): boolean {
  if (a === 0 || a === 10 || a === 127) return true; // this network, private, loopback
  if (a === 100 && b! >= 64 && b! <= 127) return true; // CGNAT
  if (a === 169 && b === 254) return true; // link-local (cloud metadata)
  if (a === 172 && b! >= 16 && b! <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF, TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a! >= 224) return true; // multicast, reserved, broadcast
  return false;
}

function expandIpv6(addr: string): number[] | null {
  let s = addr.toLowerCase();
  // Embedded IPv4 tail (::ffff:1.2.3.4); URL usually rewrites it to hex already.
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (v4) {
    const p = parseIpv4(v4[1]!);
    if (!p) return null;
    s = s.slice(0, -v4[1]!.length) + `${((p[0]! << 8) | p[1]!).toString(16)}:${((p[2]! << 8) | p[3]!).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  const groups = [...head, ...Array(fill).fill("0"), ...tail];
  if (groups.length !== 8) return null;
  const nums = groups.map((g) => parseInt(g, 16));
  return nums.every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffff) ? nums : null;
}

function ipv6Blocked(addr: string): boolean {
  const g = expandIpv6(addr);
  if (!g) return true;
  // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d): judge the IPv4 address.
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) {
    if (g[5] === 0 && g[6] === 0 && (g[7] === 0 || g[7] === 1)) return true; // :: and ::1
    return ipv4Blocked([g[6]! >> 8, g[6]! & 0xff, g[7]! >> 8, g[7]! & 0xff]);
  }
  // NAT64 (64:ff9b::/96): judge the embedded IPv4 too.
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) {
    return ipv4Blocked([g[6]! >> 8, g[6]! & 0xff, g[7]! >> 8, g[7]! & 0xff]);
  }
  // Only global unicast (2000::/3) is allowed, minus documentation space 2001:db8::/32.
  if ((g[0]! & 0xe000) !== 0x2000) return true;
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true;
  return false;
}
