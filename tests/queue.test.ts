import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { eq, sql } from "drizzle-orm";
import { enqueue, claimNext, complete, fail, retry } from "../src/server/tasks/queue";
import { backgroundTasks } from "../src/server/db/schema";
import type { Db } from "../src/server/db/client";
import { freshDb, TEST_DATABASE_URL } from "./helpers";

describe.skipIf(!TEST_DATABASE_URL)("task queue", () => {
  let db: Db;
  let close: () => Promise<void>;
  beforeEach(async () => ({ db, close } = await freshDb()));
  afterEach(async () => close());

  const row = async (id: number) => (await db.select().from(backgroundTasks).where(eq(backgroundTasks.id, id)))[0];

  it("queues a dedupe key only once", async () => {
    expect(await enqueue(db, "gmail.intake", { m: 1 }, { dedupeKey: "gmail:abc" })).toBeTypeOf("number");
    expect(await enqueue(db, "gmail.intake", { m: 1 }, { dedupeKey: "gmail:abc" })).toBeNull();
  });

  it("never hands the same task to two overlapping runs", async () => {
    await enqueue(db, "t", {});
    const [a, b] = await Promise.all([claimNext(db, "w1", 60), claimNext(db, "w2", 60)]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
  });

  it("claims by priority, and skips tasks that aren't due", async () => {
    await enqueue(db, "later", {}, { runAfter: new Date(Date.now() + 60_000), priority: 1 });
    await enqueue(db, "low", {}, { priority: 200 });
    await enqueue(db, "high", {}, { priority: 10 });
    expect((await claimNext(db, "w", 60))?.type).toBe("high");
    expect((await claimNext(db, "w", 60))?.type).toBe("low");
    expect(await claimNext(db, "w", 60)).toBeNull();
  });

  it("retries with backoff, then gives up after maxAttempts", async () => {
    const id = (await enqueue(db, "t", {}, { maxAttempts: 2 }))!;
    let task = (await claimNext(db, "w", 60))!;
    expect(await fail(db, task, "w", "boom")).toBe("retrying");
    let r = await row(id);
    expect(r.status).toBe("queued");
    expect(r.runAfter.getTime()).toBeGreaterThan(Date.now() + 20_000);

    await db.update(backgroundTasks).set({ runAfter: new Date() }).where(eq(backgroundTasks.id, id));
    task = (await claimNext(db, "w", 60))!;
    expect(task.attempts).toBe(2);
    expect(await fail(db, task, "w", "boom again")).toBe("failed");
    r = await row(id);
    expect(r.status).toBe("failed");
    expect(r.lastError).toBe("boom again");

    expect(await retry(db, id)).toBe(true);
    expect((await row(id)).status).toBe("queued");
  });

  it("re-claims a task whose run died, and ignores the dead run's late result", async () => {
    const id = (await enqueue(db, "t", {}))!;
    const first = (await claimNext(db, "dead-run", 60))!;
    await db.execute(sql`UPDATE background_tasks SET locked_until = now() - interval '1 second' WHERE id = ${id}`);

    const second = (await claimNext(db, "new-run", 60))!;
    expect(second.id).toBe(id);
    expect(second.attempts).toBe(2);

    await complete(db, first, "dead-run", { stale: true });
    expect((await row(id)).status).toBe("running");
    await complete(db, second, "new-run", { ok: true });
    const r = await row(id);
    expect(r.status).toBe("done");
    expect(r.result).toEqual({ ok: true });
  });
});
