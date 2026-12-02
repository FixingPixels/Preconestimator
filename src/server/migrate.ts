import path from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { getDb, closeDb } from "./db/client";

/**
 * Applies pending migrations from ./drizzle. Runs before the server starts
 * (npm start), so a deploy that changes the schema migrates itself.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
// src/server → ../../drizzle ; dist/server → ../../drizzle
const migrationsFolder = path.resolve(here, "../../drizzle");

await migrate(getDb(), { migrationsFolder });
console.log(`[migrate] database is up to date (${migrationsFolder})`);
await closeDb();
