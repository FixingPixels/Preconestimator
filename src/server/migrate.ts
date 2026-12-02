import { getDb, closeDb } from "./db/client";
import { runMigrations } from "./db/migrations";

/** Manual migration (npm run db:migrate). The server also migrates itself on start. */
const folder = await runMigrations(getDb());
console.log(`[migrate] database is up to date (${folder})`);
await closeDb();
