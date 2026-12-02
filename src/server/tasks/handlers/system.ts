import { sql } from "drizzle-orm";
import type { TaskDefinition } from "../registry";

/** Deletes finished task rows and old cron run records so the tables stay small. */
export const pruneTask: TaskDefinition = {
  type: "system.prune",
  description: "Delete finished background tasks older than 30 days and cron runs older than 14 days",
  async run(_payload, { db }) {
    const tasks = await db.execute(sql`
      DELETE FROM background_tasks
       WHERE status IN ('done', 'cancelled') AND finished_at < now() - interval '30 days'`);
    const runs = await db.execute(sql`DELETE FROM cron_runs WHERE started_at < now() - interval '14 days'`);
    return { tasksDeleted: tasks.rowCount ?? 0, cronRunsDeleted: runs.rowCount ?? 0 };
  },
};

/** No-op used to check the pipeline end to end from the System page. */
export const pingTask: TaskDefinition = {
  type: "system.ping",
  description: "Does nothing; proves cron is picking up queued tasks",
  async run(payload) {
    return { pong: true, queuedAt: payload.queuedAt ?? null, ranAt: new Date().toISOString() };
  },
};
