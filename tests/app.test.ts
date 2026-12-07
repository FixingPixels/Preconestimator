import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createApp } from "../src/server/app";
import type { Db } from "../src/server/db/client";
import { freshDb, testConfig, TEST_DATABASE_URL } from "./helpers";

describe.skipIf(!TEST_DATABASE_URL)("HTTP app", () => {
  let db: Db;
  let close: () => Promise<void>;
  beforeEach(async () => ({ db, close } = await freshDb()));
  afterEach(async () => close());

  const cookieFrom = (res: Response) => res.headers.get("set-cookie")?.split(";")[0] ?? "";

  it("reports health without signing in", async () => {
    const app = createApp({ db, config: testConfig() });
    const res = await app.request("/api/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("requires a session for the API", async () => {
    const app = createApp({ db, config: testConfig() });
    expect((await app.request("/api/me")).status).toBe(401);
    expect((await app.request("/api/system")).status).toBe(401);
  });

  it("signs in the dev user locally and serves the API", async () => {
    const app = createApp({ db, config: testConfig({ AUTH_DEV_USER: "chris@larkinbuilders.com" }) });
    const login = await app.request("/auth/login");
    expect(login.status).toBe(302);
    const cookie = cookieFrom(login);
    expect(cookie).toMatch(/^lb_session=/);

    const me = await app.request("/api/me", { headers: { cookie } });
    expect(me.status).toBe(200);
    expect(((await me.json()) as any).email).toBe("chris@larkinbuilders.com");

    const ping = await app.request("/api/system/ping", { method: "POST", headers: { cookie } });
    expect(((await ping.json()) as any).id).toBeTypeOf("number");

    const system = (await (await app.request("/api/system", { headers: { cookie } })).json()) as any;
    expect(system.tasks.counts.queued).toBe(1);
    expect(system.integrations).toEqual({ googleSignIn: false, googleWorkspace: false, jobtread: false, claude: false, airtable: false });

    expect((await app.request("/api/jobs", { headers: { cookie } })).status).toBe(200);

    await app.request("/auth/logout", { method: "POST", headers: { cookie } });
    expect((await app.request("/api/me", { headers: { cookie } })).status).toBe(401);
  });

  it("never honours the dev sign-in shortcut in production", async () => {
    const app = createApp({
      db,
      config: testConfig({ NODE_ENV: "production", AUTH_DEV_USER: "chris@larkinbuilders.com" }),
    });
    const res = await app.request("/auth/login");
    expect(res.status).toBe(503); // Google sign-in not configured; no session handed out
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("rejects an OAuth callback whose state doesn't match", async () => {
    const app = createApp({
      db,
      config: testConfig({ GOOGLE_OAUTH_CLIENT_ID: "id", GOOGLE_OAUTH_CLIENT_SECRET: "secret" }),
    });
    const res = await app.request("/auth/callback?code=x&state=forged", { headers: { cookie: "lb_oauth_state=real" } });
    expect(res.headers.get("location")).toBe("/login?error=state");
  });
});
