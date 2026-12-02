import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { config } from "./config";
import { getDb, closeDb } from "./db/client";
import { runMigrations } from "./db/migrations";
import { createApp } from "./app";
import { log } from "./log";

const c = config();
const here = path.dirname(fileURLToPath(import.meta.url));
// dist/server/index.js → dist/client
const clientDir = path.resolve(here, "../client");

// Migrate before accepting requests, so a deploy that changes the schema
// works however Velocity starts the app (entry file or npm start).
const migrationsFolder = await runMigrations(getDb());
log.info("database migrated", { migrationsFolder });

const app = createApp({ db: getDb(), config: c, clientDir });

const server = serve({ fetch: app.fetch, port: c.PORT }, (info) => {
  log.info("server listening", { port: info.port, env: c.NODE_ENV });
});

async function shutdown() {
  server.close();
  await closeDb();
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
