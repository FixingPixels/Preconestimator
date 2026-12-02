import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { eq } from "drizzle-orm";
import { runTick } from "../src/server/tasks/runner";
import { TaskRegistry, PermanentTaskError } from "../src/server/tasks/registry";
import { enqueue } from "../src/server/tasks/queue";
import { backgroundTasks, cronRuns } from "../src/server/db/schema";
import type { Db } from "../src/server/db/client";
import { freshDb, testConfig, TEST_DATABASE_URL } from "./helpers";

describe.skipIf(!TEST_DATABASE_URL)("cron runner", () => {
  let db: Db;
  let close: () => Promise<void>;
  beforeEach(async () => ({ db, close } = await freshDb()));
  afterEach(async () => close());

  const config = testConfig();
  const tick = (registry: TaskRegistry, extra: Partial<Parameters<typeof runTick>[0]> = {}) =>
    runTick({ db, config, registry, schedules: [], budgetMs: 10_000, leaseSeconds: 60, minRemainingMs: 0, ...extra });
  const statusOf = async (id: number) =>
    (await db.select().from(backgroundTasks).where(eq(backgroundTasks.id, id)))[0].status;

  it("runs queued tasks and records the cron run", async () => {
    const seen: unknown[] = [];
    const registry = new TaskRegistry().register({
      type: "echo",
      description: "",
      run: async (p) => (seen.push(p), { ok: true }),
    });
    const a = (await enqueue(db, "echo", { n: 1 }))!;
    const b = (await enqueue(db, "echo", { n: 2 }))!;

    expect(await tick(registry)).toEqual({ enqueued: 0, ran: 2, failed: 0 });
    expect(seen).toEqual([{ n: 1 }, { n: 2 }]);
    expect(await statusOf(a)).toBe("done");
    expect(await statusOf(b)).toBe("done");

    const runs = await db.select().from(cronRuns);
    expect(runs).toHaveLength(1);
    expect(runs[0].tasksRun).toBe(2);
    expect(runs[0].finishedAt).not.toBeNull();
  });

  it("fails unknown types and permanent errors without retrying; retries the rest", async () => {
    const registry = new TaskRegistry()
      .register({ type: "bad-input", description: "", run: async () => { throw new PermanentTaskError("no such bid"); } })
      .register({ type: "flaky", description: "", run: async () => { throw new Error("timeout"); } });
    const unknown = (await enqueue(db, "nope", {}))!;
    const bad = (await enqueue(db, "bad-input", {}))!;
    const flaky = (await enqueue(db, "flaky", {}))!;

    expect(await tick(registry)).toEqual({ enqueued: 0, ran: 0, failed: 3 });
    expect(await statusOf(unknown)).toBe("failed");
    expect(await statusOf(bad)).toBe("failed");
    expect(await statusOf(flaky)).toBe("queued");
  });

  it("queues each schedule slot once across overlapping runs", async () => {
    const registry = new TaskRegistry().register({ type: "sync", description: "", run: async () => null });
    const schedules = [{ type: "sync", everyMinutes: 5 }];
    const now = () => new Date("2026-12-02T15:01:00Z");
    const [r1, r2] = await Promise.all([tick(registry, { schedules, now }), tick(registry, { schedules, now })]);
    expect(r1.enqueued + r2.enqueued).toBe(1);
    expect(r1.ran + r2.ran).toBe(1);
  });

  it("stops claiming work once the time budget is spent", async () => {
    const registry = new TaskRegistry().register({
      type: "slow",
      description: "",
      run: async () => new Promise((r) => setTimeout(r, 150)),
    });
    for (let i = 0; i < 5; i++) await enqueue(db, "slow", {});
    const result = await tick(registry, { budgetMs: 200, minRemainingMs: 0 });
    expect(result.ran).toBeLessThan(5);
    expect(result.ran).toBeGreaterThan(0);
  });
});
