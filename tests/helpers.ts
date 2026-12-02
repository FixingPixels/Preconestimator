import path from "node:path";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDb, createPool, type Db } from "../src/server/db/client";
import { loadConfig, type Config } from "../src/server/config";

/**
 * Database tests need a disposable Postgres database in TEST_DATABASE_URL.
 * They are skipped when it isn't set. The schema is dropped and rebuilt.
 */
export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

export function testConfig(overrides: Record<string, string> = {}): Config {
  return loadConfig({ NODE_ENV: "test", DATABASE_URL: TEST_DATABASE_URL ?? "postgres://unused", ...overrides });
}

export async function freshDb(): Promise<{ db: Db; close: () => Promise<void> }> {
  const pool = createPool(TEST_DATABASE_URL!, false, 10);
  const db = createDb(pool);
  await db.execute(sql`DROP SCHEMA IF EXISTS public CASCADE`);
  await db.execute(sql`DROP SCHEMA IF EXISTS drizzle CASCADE`);
  await db.execute(sql`CREATE SCHEMA public`);
  await migrate(db, { migrationsFolder: path.resolve(__dirname, "../drizzle") });
  return { db, close: () => pool.end() };
}
