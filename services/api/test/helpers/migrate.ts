// Applies one migration file to a database: bun test/helpers/migrate.ts <file.sql> [test|main]
// "test" (default) uses TEST_DATABASE_URL from .env.test.local; "main" uses DATABASE_URL from .dev.vars.
import { Pool } from "@neondatabase/serverless";
import { readFileSync } from "node:fs";
import { devVars, testDatabaseUrl } from "./env";

const [file, target = "test"] = process.argv.slice(2);
if (!file) throw new Error("usage: bun test/helpers/migrate.ts <file.sql> [test|main]");
const url = target === "main" ? devVars.DATABASE_URL : testDatabaseUrl();
if (!url) throw new Error(`no database url for ${target}`);
const pool = new Pool({ connectionString: url });
try {
  await pool.query(readFileSync(file, "utf8"));
  console.log(`applied ${file} to ${target}`);
} finally {
  await pool.end();
}
