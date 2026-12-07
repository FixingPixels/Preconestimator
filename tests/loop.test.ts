import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { eq } from "drizzle-orm";
import { startTaskLoop } from "../src/server/tasks/loop";
import { TaskRegistry } from "../src/server/tasks/registry";
import { enqueue } from "../src/server/tasks/queue";
import { backgroundTasks, cronRuns } from "../src/server/db/schema";
import type { Db } from "../src/server/db/client";
import { freshDb, testConfig, TEST_DATABASE_URL } from "./helpers";

const waitFor = async (check: () => Promise<boolean>, ms = 5_000) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
};

describe.skipIf(!TEST_DATABASE_URL)("in-process task loop", () => {
  let db: Db;
  let close: () => Promise<void>;
  beforeEach(async () => ({ db, close } = await freshDb()));
  afterEach(async () => close());

  it("runs queued tasks on its own and keeps ticking", async () => {
    const registry = new TaskRegistry().register({ type: "echo", description: "", run: async () => ({ ok: true }) });
    const loop = startTaskLoop({ db, config: testConfig(), registry, schedules: [], intervalMs: 100, initialDelayMs: 0 });
    try {
      const first = (await enqueue(db, "echo", {}))!;
      const done = (id: number) => async () =>
        (await db.select().from(backgroundTasks).where(eq(backgroundTasks.id, id)))[0].status === "done";
      expect(await waitFor(done(first))).toBe(true);

      // Queued later: picked up by a subsequent tick.
      const second = (await enqueue(db, "echo", {}))!;
      expect(await waitFor(done(second))).toBe(true);
      expect((await db.select().from(cronRuns)).length).toBeGreaterThan(1);
    } finally {
      await loop.stop();
    }
  });

  it("starts work queued for now right away instead of waiting for the next tick", async () => {
    const registry = new TaskRegistry().register({ type: "echo", description: "", run: async () => ({ ok: true }) });
    // Without a wake-up this loop wouldn't tick for a minute.
    const loop = startTaskLoop({ db, config: testConfig(), registry, schedules: [], intervalMs: 60_000, initialDelayMs: 60_000 });
    try {
      const id = (await enqueue(db, "echo", {}))!;
      const done = async () => (await db.select().from(backgroundTasks).where(eq(backgroundTasks.id, id)))[0].status === "done";
      expect(await waitFor(done, 3_000)).toBe(true);
    } finally {
      await loop.stop();
    }
  });

  it("stops ticking after stop()", async () => {
    const registry = new TaskRegistry();
    const loop = startTaskLoop({ db, config: testConfig(), registry, schedules: [], intervalMs: 50, initialDelayMs: 0 });
    await new Promise((r) => setTimeout(r, 200));
    await loop.stop();
    const count = (await db.select().from(cronRuns)).length;
    await new Promise((r) => setTimeout(r, 300));
    expect((await db.select().from(cronRuns)).length).toBe(count);
  });
});
