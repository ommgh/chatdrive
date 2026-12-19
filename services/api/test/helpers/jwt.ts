import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { setJwksForTests } from "../../src/auth";

// A local Ed25519 key pair standing in for Neon Auth's JWKS (Neon Auth signs EdDSA tokens).
const { publicKey, privateKey } = await generateKeyPair("EdDSA", { crv: "Ed25519" });
const jwk = { ...(await exportJWK(publicKey)), kid: "test-key", alg: "EdDSA" };
const jwks = createLocalJWKSet({ keys: [jwk] });

/** Makes requireAuth verify tokens from signTestToken. Call in beforeAll; reset with setJwksForTests(null). */
export function useTestJwks(): void {
  setJwksForTests(jwks);
}

export async function signTestToken(sub: string, expiresIn = "15m"): Promise<string> {
  return new SignJWT({ email: `${sub}@chatdrive.test` })
    .setProtectedHeader({ alg: "EdDSA", kid: "test-key" })
    .setSubject(sub)
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(privateKey);
}
