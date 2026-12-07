import { sql, eq, and } from "drizzle-orm";
import type { Db } from "../db/client";
import { backgroundTasks } from "../db/schema";
import { wakeTaskLoop } from "./wake";

export type Task = typeof backgroundTasks.$inferSelect;

export interface EnqueueOptions {
  /** If a task with this key was ever queued, nothing new is queued. */
  dedupeKey?: string;
  runAfter?: Date;
  /** Lower runs first. Default 100. */
  priority?: number;
  maxAttempts?: number;
}

/** Queue a task. Returns its id, or null when the dedupe key already exists. */
export async function enqueue(
  db: Db,
  type: string,
  payload: Record<string, unknown> = {},
  opts: EnqueueOptions = {},
): Promise<number | null> {
  const rows = await db
    .insert(backgroundTasks)
    .values({
      type,
      payload,
      dedupeKey: opts.dedupeKey,
      runAfter: opts.runAfter ?? new Date(),
      priority: opts.priority ?? 100,
      maxAttempts: opts.maxAttempts ?? 5,
    })
    .onConflictDoNothing({ target: backgroundTasks.dedupeKey })
    .returning({ id: backgroundTasks.id });
  // Due now: don't wait for the next once-a-minute tick.
  if (rows[0] && (!opts.runAfter || opts.runAfter.getTime() <= Date.now())) wakeTaskLoop();
  return rows[0]?.id ?? null;
}

/**
 * Atomically claim the next runnable task: a queued task that is due, or a
 * running task whose lease expired (its cron run was killed). SKIP LOCKED lets
 * overlapping cron runs work side by side without taking the same task.
 */
export async function claimNext(db: Db, workerId: string, leaseSeconds: number): Promise<Task | null> {
  const result = await db.execute(sql`
    UPDATE background_tasks
       SET status = 'running',
           attempts = attempts + 1,
           locked_until = now() + make_interval(secs => ${leaseSeconds}),
           locked_by = ${workerId},
           started_at = coalesce(started_at, now())
     WHERE id = (
       SELECT id FROM background_tasks
        WHERE (status = 'queued' AND run_after <= now())
           OR (status = 'running' AND locked_until < now())
        ORDER BY priority, run_after, id
        FOR UPDATE SKIP LOCKED
        LIMIT 1
     )
 RETURNING id`);
  const id = (result.rows[0] as { id: string | number } | undefined)?.id;
  if (id === undefined) return null;
  const [task] = await db.select().from(backgroundTasks).where(eq(backgroundTasks.id, Number(id)));
  return task ?? null;
}

/** Mark a claimed task done. The lockedBy guard ignores a run whose lease was taken over. */
export async function complete(db: Db, task: Task, workerId: string, result: unknown = null): Promise<void> {
  await db
    .update(backgroundTasks)
    .set({
      status: "done",
      result: (result ?? null) as never,
      lastError: null,
      lockedUntil: null,
      finishedAt: new Date(),
    })
    .where(and(eq(backgroundTasks.id, task.id), eq(backgroundTasks.lockedBy, workerId)));
}

/** Delay before retry n (1-based): 30s, 1m, 2m, 4m ... capped at 1h. */
export function retryDelaySeconds(attempt: number): number {
  return Math.min(30 * 2 ** Math.max(0, attempt - 1), 3600);
}

/** Record a failure: retry later with backoff, or give up after maxAttempts. */
export async function fail(
  db: Db,
  task: Task,
  workerId: string,
  error: string,
  opts: { permanent?: boolean } = {},
): Promise<"retrying" | "failed"> {
  const giveUp = opts.permanent || task.attempts >= task.maxAttempts;
  await db
    .update(backgroundTasks)
    .set(
      giveUp
        ? { status: "failed", lastError: error, lockedUntil: null, finishedAt: new Date() }
        : {
            status: "queued",
            lastError: error,
            lockedUntil: null,
            runAfter: new Date(Date.now() + retryDelaySeconds(task.attempts) * 1000),
          },
    )
    .where(and(eq(backgroundTasks.id, task.id), eq(backgroundTasks.lockedBy, workerId)));
  return giveUp ? "failed" : "retrying";
}

/** Put a failed task back in the queue (from the System page). */
export async function retry(db: Db, id: number): Promise<boolean> {
  const rows = await db
    .update(backgroundTasks)
    .set({ status: "queued", attempts: 0, runAfter: new Date(), lastError: null, finishedAt: null })
    .where(and(eq(backgroundTasks.id, id), eq(backgroundTasks.status, "failed")))
    .returning({ id: backgroundTasks.id });
  return rows.length > 0;
}
