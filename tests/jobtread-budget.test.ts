import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { eq } from "drizzle-orm";
import {
  csiDivisionOf,
  mapCostItem,
  setPackageBudgetLines,
  suggestBudgetLines,
  syncJobBudget,
  type PaveCostItem,
} from "../src/server/integrations/jobtread-budget";
import { budgetLines, jobs, packages } from "../src/server/db/schema";
import type { Db } from "../src/server/db/client";
import { freshDb, testConfig, TEST_DATABASE_URL } from "./helpers";
import { fortyOak } from "./fixtures/budget-40-oak";

describe("budget line mapping", () => {
  it("reads the CSI division from the line or its group", () => {
    expect(csiDivisionOf("31 00 00 Sitework")).toBe("31");
    expect(csiDivisionOf("Plumbing - Labor", "22 Plumbing")).toBe("22"); // 58 Blanchard style
    expect(csiDivisionOf("General Conditions", "General Conditions")).toBeNull();
    expect(csiDivisionOf("2 Old County Road")).toBeNull();
    expect(csiDivisionOf("2024 allowance")).toBeNull();
    expect(csiDivisionOf("033000 Concrete")).toBeNull();
  });

  it("maps a JobTread cost item", () => {
    expect(mapCostItem(fortyOak[6], 6)).toEqual({
      jobtreadCostItemId: "22PgLKFarvzR",
      lineName: "31 00 00 Sitework",
      description: "Erosion control, site demo, earthwork & building prep, utilities, retaining walls.",
      costGroup: "Trade Work",
      costCode: "3-2000",
      costCodeName: "EXCAVATION - BACKFILL",
      costType: "Subcontractor",
      csiDivision: "31",
      budgetCost: "850000.00",
      budgetPrice: "850000.00",
      sortOrder: 6,
    });
  });
});

describe("budget line suggestions", () => {
  const lines = fortyOak.map((i, n) => ({ ...mapCostItem(i, n), id: n + 1, removedAt: null }));
  const names = (ids: number[]) => ids.map((id) => lines[id - 1].lineName);

  it("suggests lines whose cost code or name matches the trade, not the whole division", () => {
    // Division 07 also holds siding and roofing; only the insulation-coded lines are suggested.
    expect(names(suggestBudgetLines({ trade: "Insulation", csiDivision: "07" }, lines))).toEqual([
      "07 22 00 Thermal Insulation & Firestopping",
      "07 81 00 Fireproofing",
    ]);
    expect(names(suggestBudgetLines({ trade: "Excavation", csiDivision: "31" }, lines))).toEqual(["31 00 00 Sitework"]);
  });

  it("falls back to the CSI division when no name matches", () => {
    expect(names(suggestBudgetLines({ trade: "Site Work", csiDivision: "31" }, lines))).toEqual(["31 00 00 Sitework"]);
  });

  it("never suggests removed lines", () => {
    const gone = lines.map((l) => (l.lineName.startsWith("31") ? { ...l, removedAt: new Date() } : l));
    expect(suggestBudgetLines({ trade: "Site Work", csiDivision: "31" }, gone)).toEqual([]);
  });
});

describe.skipIf(!TEST_DATABASE_URL)("syncJobBudget", () => {
  let db: Db;
  let close: () => Promise<void>;
  let jobId: number;
  beforeEach(async () => {
    ({ db, close } = await freshDb());
    const [job] = await db.insert(jobs).values({ jobtreadJobId: "22Pfc8kNyuHu", name: "40 Oak St", jobCode: "OAK" }).returning();
    jobId = job.id;
  });
  afterEach(async () => close());

  /** Fake JobTread serving the given cost items, two per page, enforcing the documents filter. */
  function fakeJobTread(items: PaveCostItem[]) {
    const calls: any[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      const q = JSON.parse(String(init.body)).query.job;
      calls.push(q);
      expect(q.costItems.$.where).toEqual([["document", "id"], null]);
      const start = Number(q.costItems.$.page ?? 0);
      const nodes = items.slice(start, start + 2);
      const nextPage = start + 2 < items.length ? String(start + 2) : null;
      return new Response(JSON.stringify({ job: { costItems: { nodes, nextPage } } }));
    }) as typeof fetch;
    return { fetchImpl, calls };
  }

  it("mirrors the budget across pages, in JobTread's order", async () => {
    const { fetchImpl, calls } = fakeJobTread(fortyOak);
    const result = await syncJobBudget(db, testConfig({ JOBTREAD_GRANT_KEY: "k" }), jobId, fetchImpl);
    expect(result).toEqual({ lines: 8, removed: 0, cost: 2881782, price: 2881782 });
    expect(calls).toHaveLength(4);
    const rows = await db.select().from(budgetLines).orderBy(budgetLines.sortOrder);
    expect(rows.map((r) => r.lineName)[6]).toBe("31 00 00 Sitework");
    expect((await db.select().from(jobs))[0].budgetSyncedAt).not.toBeNull();
  });

  it("re-totals linked packages when JobTread changes, and keeps removed lines (unlinked from the total)", async () => {
    const c = testConfig({ JOBTREAD_GRANT_KEY: "k" });
    await syncJobBudget(db, c, jobId, fakeJobTread(fortyOak).fetchImpl);
    const [pkg] = await db
      .insert(packages)
      .values({ jobId, packageCode: "OAK-31", trade: "Site Work", csiDivision: "31", budgetCost: "1.00" })
      .returning();
    const [sitework] = await db.select().from(budgetLines).where(eq(budgetLines.jobtreadCostItemId, "22PgLKFarvzR"));
    expect(await setPackageBudgetLines(db, pkg.id, [sitework.id])).toEqual({ lines: 1, budgetCost: 850000 });

    // Sitework budget revised in JobTread.
    const revised = fortyOak.map((i) => (i.id === "22PgLKFarvzR" ? { ...i, cost: 1200000, price: 1200000 } : i));
    await syncJobBudget(db, c, jobId, fakeJobTread(revised).fetchImpl);
    expect(Number((await db.select().from(packages))[0].budgetCost)).toBe(1200000);

    // The line is deleted in JobTread: kept, marked removed, no longer counted.
    const result = await syncJobBudget(db, c, jobId, fakeJobTread(revised.filter((i) => i.id !== "22PgLKFarvzR")).fetchImpl);
    expect(result.removed).toBe(1);
    const [gone] = await db.select().from(budgetLines).where(eq(budgetLines.id, sitework.id));
    expect(gone.removedAt).not.toBeNull();
    expect(Number((await db.select().from(packages))[0].budgetCost)).toBe(0);

    // ...and restored if it comes back.
    await syncJobBudget(db, c, jobId, fakeJobTread(revised).fetchImpl);
    expect((await db.select().from(budgetLines).where(eq(budgetLines.id, sitework.id)))[0].removedAt).toBeNull();
  });

  it("refuses lines from another job, and leaves a hand-typed budget alone when no lines are linked", async () => {
    await syncJobBudget(db, testConfig({ JOBTREAD_GRANT_KEY: "k" }), jobId, fakeJobTread(fortyOak).fetchImpl);
    const [other] = await db.insert(jobs).values({ name: "Other job" }).returning();
    const [pkg] = await db
      .insert(packages)
      .values({ jobId: other.id, packageCode: "OTH-07", trade: "Insulation", budgetCost: "6500.00" })
      .returning();
    const [line] = await db.select().from(budgetLines).limit(1);
    await expect(setPackageBudgetLines(db, pkg.id, [line.id])).rejects.toThrow(/aren't on this job/);
    expect(await setPackageBudgetLines(db, pkg.id, [])).toEqual({ lines: 0, budgetCost: 6500 });
  });
});
