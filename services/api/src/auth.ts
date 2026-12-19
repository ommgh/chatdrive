import { createMiddleware } from "hono/factory";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import type { AppEnv } from "./types";

// Verifies the Neon Auth (Better Auth) JWT sent as `Authorization: Bearer …`, or for WebSockets
// in `Sec-WebSocket-Protocol: chatdrive, <jwt>` (browsers can't set headers on a WebSocket, and
// the token must never go in the URL). See docs/ARCHITECTURE.md, "Auth".

/** Subprotocol the client offers next to the token; the server echoes it back. */
export const WS_PROTOCOL = "chatdrive";

const jwksCache = new Map<string, JWTVerifyGetKey>();

/** Tests can swap in a local key set. */
let jwksOverride: JWTVerifyGetKey | null = null;
export function setJwksForTests(jwks: JWTVerifyGetKey | null) {
  jwksOverride = jwks;
}

function getJwks(url: string): JWTVerifyGetKey {
  if (jwksOverride) return jwksOverride;
  let jwks = jwksCache.get(url);
  if (!jwks) {
    // jose caches the key set and refetches on an unknown `kid` (cooldown 30s).
    jwks = createRemoteJWKSet(new URL(url), { cacheMaxAge: 10 * 60 * 1000 });
    jwksCache.set(url, jwks);
  }
  return jwks;
}

/** Returns the user id (sub) of a valid token, or null. */
export async function verifyToken(env: Env, token: string): Promise<string | null> {
  try {
    const { payload } = await jwtVerify(token, getJwks(env.NEON_AUTH_JWKS_URL), {
      clockTolerance: 30,
    });
    return typeof payload.sub === "string" && payload.sub ? payload.sub : null;
  } catch {
    return null;
  }
}

export function tokenFromRequest(req: Request): string | null {
  const auth = req.headers.get("Authorization");
  if (auth?.startsWith("Bearer ")) return auth.slice(7).trim() || null;
  const protocols = req.headers.get("Sec-WebSocket-Protocol");
  if (protocols) {
    const parts = protocols.split(",").map((p) => p.trim());
    if (parts[0] === WS_PROTOCOL && parts[1]) return parts[1];
  }
  return null;
}

export const requireAuth = createMiddleware<AppEnv>(async (c, next) => {
  const token = tokenFromRequest(c.req.raw);
  const userId = token ? await verifyToken(c.env, token) : null;
  if (!userId) return c.json({ error: "unauthorized", code: "unauthorized" }, 401);
  c.set("userId", userId);
  await next();
});
