import crypto from "node:crypto";
import { Hono, type Context } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import type { AppEnv } from "../app";
import { authUrl, verifyCallback, isAllowedAccount } from "../auth/google";
import { createSession, deleteSession, upsertUser, SESSION_COOKIE, SESSION_DAYS } from "../auth/session";
import { log, errorMessage } from "../log";

const STATE_COOKIE = "lb_oauth_state";

export function authRoutes() {
  const r = new Hono<AppEnv>();

  async function startSession(c: Context<AppEnv>, userId: number) {
    const { token } = await createSession(c.var.db, userId);
    setCookie(c, SESSION_COOKIE, token, {
      httpOnly: true,
      secure: c.var.config.NODE_ENV === "production",
      sameSite: "Lax",
      path: "/",
      maxAge: SESSION_DAYS * 86_400,
    });
  }

  r.get("/login", async (c) => {
    const cfg = c.var.config;
    // Local development shortcut. Never honoured in production.
    if (cfg.AUTH_DEV_USER && cfg.NODE_ENV !== "production") {
      const user = await upsertUser(c.var.db, { email: cfg.AUTH_DEV_USER, name: "Dev User" });
      await startSession(c, user.id);
      return c.redirect("/");
    }
    if (!cfg.GOOGLE_OAUTH_CLIENT_ID || !cfg.GOOGLE_OAUTH_CLIENT_SECRET) {
      return c.text("Google sign-in is not configured yet. See docs/DEPLOYMENT.md.", 503);
    }
    const state = crypto.randomBytes(24).toString("base64url");
    setCookie(c, STATE_COOKIE, state, {
      httpOnly: true,
      secure: cfg.NODE_ENV === "production",
      sameSite: "Lax",
      path: "/auth",
      maxAge: 600,
    });
    return c.redirect(authUrl(cfg, state));
  });

  r.get("/callback", async (c) => {
    const cfg = c.var.config;
    const expected = getCookie(c, STATE_COOKIE);
    deleteCookie(c, STATE_COOKIE, { path: "/auth" });
    const { code, state, error } = c.req.query();
    if (error) return c.redirect(`/login?error=${encodeURIComponent(error)}`);
    if (!code || !state || !expected || state !== expected) return c.redirect("/login?error=state");

    try {
      const claims = await verifyCallback(cfg, code);
      if (!isAllowedAccount(claims, cfg.ALLOWED_EMAIL_DOMAIN)) {
        log.warn("sign-in refused", { email: claims.email, hd: claims.hd });
        return c.redirect("/login?error=domain");
      }
      const user = await upsertUser(c.var.db, {
        email: claims.email!,
        name: claims.name,
        pictureUrl: claims.picture,
      });
      await startSession(c, user.id);
      return c.redirect("/");
    } catch (err) {
      log.error("sign-in failed", { error: errorMessage(err) });
      return c.redirect("/login?error=google");
    }
  });

  r.post("/logout", async (c) => {
    await deleteSession(c.var.db, getCookie(c, SESSION_COOKIE));
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.json({ ok: true });
  });

  return r;
}
