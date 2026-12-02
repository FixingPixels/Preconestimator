import fs from "node:fs";
import path from "node:path";
import { Hono } from "hono";
import { getCookie } from "hono/cookie";
import { secureHeaders } from "hono/secure-headers";
import { serveStatic } from "@hono/node-server/serve-static";
import { sql } from "drizzle-orm";
import type { Db } from "./db/client";
import type { Config } from "./config";
import { userForSession, SESSION_COOKIE, type User } from "./auth/session";
import { authRoutes } from "./routes/auth";
import { apiRoutes } from "./routes/api";
import { log, errorMessage } from "./log";

export type AppEnv = {
  Variables: { db: Db; config: Config; user: User | null };
};

export interface AppOptions {
  db: Db;
  config: Config;
  /** Built React app (dist/client). Served with an SPA fallback when present. */
  clientDir?: string;
}

export function createApp({ db, config, clientDir }: AppOptions) {
  const app = new Hono<AppEnv>();

  app.use("*", secureHeaders());
  app.use("*", async (c, next) => {
    c.set("db", db);
    c.set("config", config);
    c.set("user", null);
    await next();
  });

  app.onError((err, c) => {
    log.error("request failed", { path: c.req.path, error: errorMessage(err) });
    return c.json({ error: "Internal server error" }, 500);
  });

  // Public: used by uptime checks and after deploys.
  app.get("/api/health", async (c) => {
    try {
      await db.execute(sql`select 1`);
      return c.json({ ok: true });
    } catch {
      return c.json({ ok: false }, 503);
    }
  });

  app.route("/auth", authRoutes());

  // Everything else under /api requires a signed-in @larkinbuilders.com user.
  app.use("/api/*", async (c, next) => {
    const user = await userForSession(db, getCookie(c, SESSION_COOKIE));
    if (!user) return c.json({ error: "Not signed in" }, 401);
    c.set("user", user);
    await next();
  });
  app.route("/api", apiRoutes());
  app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));

  if (clientDir && fs.existsSync(path.join(clientDir, "index.html"))) {
    const rel = path.relative(process.cwd(), clientDir) || ".";
    const indexHtml = fs.readFileSync(path.join(clientDir, "index.html"), "utf8");
    app.use("/assets/*", serveStatic({ root: rel }));
    app.use("*", serveStatic({ root: rel }));
    // Client-side routes (/jobs/12, /system, ...) all load the SPA.
    app.get("*", (c) => c.html(indexHtml));
  }

  return app;
}
