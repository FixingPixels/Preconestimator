import type { Db } from "../db/client";
import type { Config } from "../config";
import { log, errorMessage } from "../log";
import type { TaskRegistry } from "./registry";
import type { Schedule } from "./schedules";
import { runTick } from "./runner";
import { setTaskLoopWaker } from "./wake";

export interface TaskLoopOptions {
  db: Db;
  config: Config;
  registry: TaskRegistry;
  schedules: Schedule[];
  /** Time between the starts of two ticks when there is no work. */
  intervalMs?: number;
  /** Delay before the first tick, so startup isn't slowed. */
  initialDelayMs?: number;
}

export interface TaskLoop {
  /** Start a tick now if idle (enqueue() calls this for work that is due). */
  wake(): void;
  /** Stop scheduling ticks; waits up to `graceMs` for a running tick to finish. */
  stop(graceMs?: number): Promise<void>;
}

/**
 * Runs the task runner inside the web server process. Velocity keeps the
 * server running (SSR), so this replaces the need for a cron job. Ticks never
 * overlap within a process; across processes (two instances, or an optional
 * cron job as well) the queue's SKIP LOCKED claiming and schedule dedupe keys
 * keep everything safe.
 */
export function startTaskLoop(opts: TaskLoopOptions): TaskLoop {
  const interval = opts.intervalMs ?? 60_000;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | null = null;

  const schedule = (ms: number) => {
    if (!stopped) timer = setTimeout(tick, ms);
  };

  function tick() {
    const started = Date.now();
    running = runTick({
      db: opts.db,
      config: opts.config,
      registry: opts.registry,
      schedules: opts.schedules,
      budgetMs: opts.config.TICK_BUDGET_SECONDS * 1000,
      leaseSeconds: opts.config.TASK_LEASE_SECONDS,
    })
      .then((r) => {
        if (r.enqueued || r.ran || r.failed) log.info("task loop tick", { ...r });
        // Work was found: check again straight away in case more is queued.
        schedule(r.ran || r.failed ? 1_000 : Math.max(1_000, interval - (Date.now() - started)));
      })
      .catch((err) => {
        log.error("task loop tick crashed", { error: errorMessage(err) });
        schedule(interval);
      })
      .finally(() => {
        running = null;
      });
  }

  schedule(opts.initialDelayMs ?? 5_000);

  /** Run a tick now if the loop is idle; if one is running, it picks the new work up itself. */
  function wake() {
    if (stopped || running) return;
    clearTimeout(timer);
    schedule(0);
  }
  setTaskLoopWaker(wake);

  return {
    wake,
    async stop(graceMs = 5_000) {
      stopped = true;
      setTaskLoopWaker(null);
      clearTimeout(timer);
      if (running) {
        // A task cut off here is retried by a later tick once its lease expires.
        await Promise.race([running, new Promise((r) => setTimeout(r, graceMs))]);
      }
    },
  };
}
