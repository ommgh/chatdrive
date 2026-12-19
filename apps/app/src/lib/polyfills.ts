// Imported first by providers.tsx, before anything from @chatdrive/core generates ids.
// Hermes has no Web Crypto: core's uuidv7() needs crypto.getRandomValues.
import { getRandomValues } from "expo-crypto";

type CryptoLike = { getRandomValues?: (a: Uint8Array) => Uint8Array };
const g = globalThis as { crypto?: CryptoLike };

if (!g.crypto) {
  g.crypto = {};
}
if (typeof g.crypto.getRandomValues !== "function") {
  g.crypto.getRandomValues = <T extends Uint8Array>(a: T): T => getRandomValues(a);
}

export {};
