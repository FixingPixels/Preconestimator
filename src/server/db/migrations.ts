import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import type { Db } from "./client";

/**
 * Migrations live in ./drizzle at the repo root. This code runs from
 * src/server/db (tsx, tests) or dist/server (bundled), so look upward for it.
 */
function migrationsFolder(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const up of ["../..", "../../.."]) {
    const candidate = path.resolve(here, up, "drizzle");
    if (fs.existsSync(path.join(candidate, "meta", "_journal.json"))) return candidate;
  }
  throw new Error(`Migrations folder not found above ${here}`);
}

/** Apply pending migrations. Safe on every start: does nothing when up to date. */
export async function runMigrations(db: Db): Promise<string> {
  const folder = migrationsFolder();
  await migrate(db, { migrationsFolder: folder });
  return folder;
}
