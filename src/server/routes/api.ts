import { Hono } from "hono";
import { sql, desc, eq } from "drizzle-orm";
import type { AppEnv } from "../app";
import { integrationStatus } from "../config";
import { backgroundTasks, cronRuns } from "../db/schema";
import { enqueue, retry } from "../tasks/queue";
import { schedules } from "../tasks/schedules";
import { buildRegistry } from "../tasks";
import { testJobTread } from "../integrations/jobtread";
import { testGoogleWorkspace } from "../integrations/google";
import { testClaude } from "../integrations/claude";
import { testAirtable } from "../integrations/airtable";
import { lastAirtableReport } from "../integrations/airtable-sync";
import { errorMessage } from "../log";
import type { Me, SystemStatus, TestResult } from "@shared/api";
import { jobRoutes } from "./jobs";

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);

export function apiRoutes() {
  const r = new Hono<AppEnv>();

  r.get("/me", (c) => {
    const u = c.var.user!;
    const me: Me = { id: u.id, email: u.email, name: u.name, pictureUrl: u.pictureUrl, role: u.role };
    return c.json(me);
  });

  r.get("/system", async (c) => {
    const db = c.var.db;
    const recentRuns = await db.select().from(cronRuns).orderBy(desc(cronRuns.startedAt)).limit(10);
    const counts = await db.execute(
      sql`SELECT status, count(*)::int AS n FROM background_tasks GROUP BY status`,
    );
    const failed = await db
      .select()
      .from(backgroundTasks)
      .where(eq(backgroundTasks.status, "failed"))
      .orderBy(desc(backgroundTasks.finishedAt))
      .limit(20);
    const recent = await db.select().from(backgroundTasks).orderBy(desc(backgroundTasks.createdAt)).limit(15);
    const last = recentRuns[0];

    const status: SystemStatus = {
      integrations: integrationStatus(c.var.config),
      cron: {
        lastRunAt: iso(last?.startedAt),
        lastFinishedAt: iso(last?.finishedAt),
        lastError: last?.error ?? null,
        recent: recentRuns.map((r) => ({
          id: r.id,
          startedAt: iso(r.startedAt)!,
          finishedAt: iso(r.finishedAt),
          tasksEnqueued: r.tasksEnqueued,
          tasksRun: r.tasksRun,
          tasksFailed: r.tasksFailed,
          error: r.error,
        })),
      },
      tasks: {
        counts: Object.fromEntries(counts.rows.map((row: any) => [row.status, row.n])),
        failed: failed.map((t) => ({
          id: t.id,
          type: t.type,
          attempts: t.attempts,
          lastError: t.lastError,
          finishedAt: iso(t.finishedAt),
        })),
        recent: recent.map((t) => ({
          id: t.id,
          type: t.type,
          status: t.status,
          createdAt: iso(t.createdAt)!,
          finishedAt: iso(t.finishedAt),
        })),
      },
      taskTypes: buildRegistry()
        .list()
        .map((d) => ({ type: d.type, description: d.description })),
      schedules: schedules.map((s) => ({
        type: s.type,
        when: "everyMinutes" in s ? `every ${s.everyMinutes} min` : `daily at ${s.dailyAt}`,
      })),
      airtable: { lastRun: await lastAirtableReport(db) },
    };
    return c.json(status);
  });

  /** Run the Airtable sync now instead of waiting for the next 15-minute run. */
  r.post("/system/airtable/sync", async (c) => {
    const cfg = c.var.config;
    if (!cfg.AIRTABLE_TOKEN || !cfg.AIRTABLE_BASE_ID) return c.json({ error: "Airtable is not configured" }, 400);
    const id = await enqueue(c.var.db, "airtable.sync", { requestedBy: c.var.user!.email }, { priority: 10 });
    return c.json({ id });
  });

  /** Queue a no-op task; if it shows as done within a minute or two, cron is working. */
  r.post("/system/ping", async (c) => {
    const id = await enqueue(c.var.db, "system.ping", { queuedAt: new Date().toISOString() }, { priority: 10 });
    return c.json({ id });
  });

  r.post("/system/tasks/:id/retry", async (c) => {
    const ok = await retry(c.var.db, Number(c.req.param("id")));
    return ok ? c.json({ ok }) : c.json({ ok, error: "Task not found or not failed" }, 404);
  });

  const testers = {
    jobtread: testJobTread,
    googleWorkspace: testGoogleWorkspace,
    claude: testClaude,
    airtable: testAirtable,
  } as const;

  r.post("/integrations/:name/test", async (c) => {
    const name = c.req.param("name") as keyof typeof testers;
    const tester = testers[name];
    if (!tester) return c.json({ ok: false, detail: null, error: "Unknown integration" } satisfies TestResult, 404);
    try {
      const detail = await tester(c.var.config);
      return c.json({ ok: true, detail, error: null } satisfies TestResult);
    } catch (err) {
      // First line only: stack traces stay in the server log.
      const message = errorMessage(err).split("\n")[0];
      return c.json({ ok: false, detail: null, error: message } satisfies TestResult);
    }
  });

  r.route("/", jobRoutes());

  return r;
}
