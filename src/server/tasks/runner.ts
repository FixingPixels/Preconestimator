import os from "node:os";
import { eq } from "drizzle-orm";
import type { Db } from "../db/client";
import type { Config } from "../config";
import { cronRuns } from "../db/schema";
import { log, errorMessage } from "../log";
import { enqueue, claimNext, complete, fail, type Task } from "./queue";
import { PermanentTaskError, type TaskRegistry } from "./registry";
import { scheduleSlotKey, type Schedule } from "./schedules";

export interface TickOptions {
  db: Db;
  config: Config;
  registry: TaskRegistry;
  schedules: Schedule[];
  /** Stop claiming new tasks after this long. */
  budgetMs: number;
  leaseSeconds: number;
  /** Don't start a task with less than this left in the budget. */
  minRemainingMs?: number;
  now?: () => Date;
}

export interface TickResult {
  enqueued: number;
  ran: number;
  failed: number;
}

/** Queue the current slot of every enabled schedule. Safe to call any number of times. */
export async function enqueueDueSchedules(db: Db, config: Config, schedules: Schedule[], now: Date): Promise<number> {
  let count = 0;
  for (const s of schedules) {
    if (s.enabled && !s.enabled(config)) continue;
    const key = scheduleSlotKey(s, now, config.TIMEZONE);
    if (!key) continue;
    if ((await enqueue(db, s.type, s.payload ?? {}, { dedupeKey: key, maxAttempts: 3 })) !== null) count++;
  }
  return count;
}

async function runOne(task: Task, workerId: string, opts: TickOptions, tickDeadline: Date): Promise<boolean> {
  const { db, config, registry } = opts;
  const def = registry.get(task.type);
  if (!def) {
    await fail(db, task, workerId, `Unknown task type: ${task.type}`, { permanent: true });
    return false;
  }
  if (task.attempts > task.maxAttempts) {
    // Claimed again after its lease expired once too often: the handler keeps dying mid-run.
    await fail(db, task, workerId, task.lastError ?? "Run was interrupted too many times", { permanent: true });
    return false;
  }

  // A task with its own limit gets that long, capped below the lease.
  const deadline = def.timeoutSeconds
    ? new Date(Date.now() + Math.min(def.timeoutSeconds, opts.leaseSeconds - 10) * 1000)
    : tickDeadline;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(0, deadline.getTime() - Date.now()));
  const started = Date.now();
  try {
    const result = await def.run((task.payload ?? {}) as Record<string, unknown>, {
      db,
      config,
      task,
      signal: controller.signal,
      deadline,
    });
    await complete(db, task, workerId, result);
    log.info("task done", { id: task.id, type: task.type, ms: Date.now() - started });
    return true;
  } catch (err) {
    const outcome = await fail(db, task, workerId, errorMessage(err), {
      permanent: err instanceof PermanentTaskError,
    });
    log.warn("task failed", { id: task.id, type: task.type, attempt: task.attempts, outcome, error: String(err) });
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * One cron invocation: queue due schedules, then work through the queue until
 * the time budget is spent or nothing is runnable.
 */
export async function runTick(opts: TickOptions): Promise<TickResult> {
  const now = opts.now ?? (() => new Date());
  const workerId = `${os.hostname()}:${process.pid}:${Date.now()}`;
  const startedAt = now();
  const deadline = new Date(startedAt.getTime() + opts.budgetMs);
  const minRemaining = opts.minRemainingMs ?? 5_000;

  const [run] = await opts.db.insert(cronRuns).values({ runner: workerId }).returning({ id: cronRuns.id });
  const result: TickResult = { enqueued: 0, ran: 0, failed: 0 };
  let error: string | null = null;

  try {
    result.enqueued = await enqueueDueSchedules(opts.db, opts.config, opts.schedules, startedAt);
    while (deadline.getTime() - now().getTime() > minRemaining) {
      const task = await claimNext(opts.db, workerId, opts.leaseSeconds);
      if (!task) break;
      const ok = await runOne(task, workerId, opts, deadline);
      if (ok) result.ran++;
      else result.failed++;
    }
  } catch (err) {
    error = errorMessage(err);
    throw err;
  } finally {
    await opts.db
      .update(cronRuns)
      .set({
        finishedAt: new Date(),
        tasksEnqueued: result.enqueued,
        tasksRun: result.ran,
        tasksFailed: result.failed,
        error,
      })
      .where(eq(cronRuns.id, run.id));
  }
  return result;
}
