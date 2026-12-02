import { config } from "./config";
import { getDb, closeDb } from "./db/client";
import { log, errorMessage } from "./log";
import { buildRegistry } from "./tasks";
import { schedules } from "./tasks/schedules";
import { runTick } from "./tasks/runner";

/**
 * Cron entry point. On Velocity, schedule every minute:
 *
 *   * * * * * . /etc/profile && cd <app dir> && node dist/server/cron.js
 *
 * `. /etc/profile` loads the app's environment variables, which cron does not
 * do by itself.
 */
const c = config();
try {
  const result = await runTick({
    db: getDb(),
    config: c,
    registry: buildRegistry(),
    schedules,
    budgetMs: c.TICK_BUDGET_SECONDS * 1000,
    leaseSeconds: c.TASK_LEASE_SECONDS,
  });
  log.info("cron tick finished", { ...result });
} catch (err) {
  log.error("cron tick crashed", { error: errorMessage(err) });
  process.exitCode = 1;
} finally {
  await closeDb();
}
