import type { Db } from "../db/client";
import type { Config } from "../config";
import type { Task } from "./queue";

export interface TaskContext {
  db: Db;
  config: Config;
  task: Task;
  /** Aborts when this cron run's time budget is spent. Long handlers should check it and save progress. */
  signal: AbortSignal;
  deadline: Date;
}

export interface TaskDefinition {
  type: string;
  description: string;
  /**
   * Time this task may run, overriding the tick's remaining budget. For work
   * that can't be split (one Claude call on a PDF). Must stay under
   * TASK_LEASE_SECONDS or another run could pick the task up mid-flight.
   */
  timeoutSeconds?: number;
  run: (payload: Record<string, unknown>, ctx: TaskContext) => Promise<unknown>;
}

/** Thrown by a handler for errors that retrying cannot fix (bad input, missing record). */
export class PermanentTaskError extends Error {}

export class TaskRegistry {
  private defs = new Map<string, TaskDefinition>();

  register(def: TaskDefinition): this {
    if (this.defs.has(def.type)) throw new Error(`Task type already registered: ${def.type}`);
    this.defs.set(def.type, def);
    return this;
  }

  get(type: string): TaskDefinition | undefined {
    return this.defs.get(type);
  }

  list(): TaskDefinition[] {
    return [...this.defs.values()];
  }
}
