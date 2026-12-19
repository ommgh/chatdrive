import { readFileSync } from "node:fs";
import { join } from "node:path";

// Reads services/api/.env.test.local (gitignored): TEST_DATABASE_URL is the Neon "test" branch.
// Never print these values.
function loadEnvFile(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  let text = "";
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return out;
  }
  for (const line of text.split("\n")) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    let v = m[2]!;
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]!] = v;
  }
  return out;
}

const API_DIR = join(import.meta.dir, "..", "..");
export const testVars = loadEnvFile(join(API_DIR, ".env.test.local"));
export const devVars = loadEnvFile(join(API_DIR, ".dev.vars"));

export function testDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL ?? testVars.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL missing (services/api/.env.test.local)");
  return url;
}
