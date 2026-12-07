import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { eq } from "drizzle-orm";
import {
  applySuggestedBudgets,
  csiDivisionOf,
  mapCostItem,
  setPackageBudgetLines,
  suggestBudgetLines,
  suggestForPackage,
  syncJobBudget,
  type PaveCostItem,
} from "../src/server/integrations/jobtread-budget";
import { budgetLines, jobs, packages } from "../src/server/db/schema";
import type { Db } from "../src/server/db/client";
import { freshDb, testConfig, TEST_DATABASE_URL } from "./helpers";
import { fortyOak, fortyOakMore } from "./fixtures/budget-40-oak";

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

  // 40 Oak's real budget lines against Airtable's real OAK packages.
  const all = [...fortyOak, ...fortyOakMore].map((i, n) => ({ ...mapCostItem(i, n), id: n + 1, removedAt: null }));
  const pick = (trade: string, csiDivision: string, claimed = new Set<number>()) =>
    suggestForPackage({ trade, csiDivision }, all, claimed).lineIds.map((id) => all[id - 1].lineName);

  it("prefers matching lines in the package's own division", () => {
    // The FRAMING cost code covers steel and rough carpentry; "siding" names the siding line.
    expect(pick("Framing, Siding, Walls", "06")).toEqual(["06 10 00 Rough Carpentry"]); // OAK-06
    expect(pick("Framing, Siding, Walls", "07")).toEqual(["07 46 00 Siding"]); // OAK-07D
    expect(pick("Fire Protection", "21")).toEqual(["21 00 00 Fire Suppression"]); // OAK-21
  });

  it("keeps only the best match when a common word hits several lines", () => {
    // "fire" alone hits suppression, extinguishers and the alarm line; "fire" + "alarm" picks the alarm line.
    expect(pick("Low Voltage / Fire Alarm", "27")).toEqual(["26 00 00 Electrical & Fire Alarm"]); // OAK-27
  });

  it("ignores generic trade words and lets a catch-all package take only unclaimed lines in its division", () => {
    const claimed = new Set(all.filter((l) => /Thermal|Siding|Roofing|Fireproofing/.test(l.lineName)).map((l) => l.id));
    expect(pick("Other", "07", claimed)).toEqual(["07 10 00 Dampproofing / Waterproofing"]); // OAK-07E
    expect(suggestForPackage({ trade: "Other", csiDivision: "01" }, all).basis).toBe("none"); // OAK-01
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

describe.skipIf(!TEST_DATABASE_URL)("applySuggestedBudgets", () => {
  let db: Db;
  let close: () => Promise<void>;
  beforeEach(async () => ({ db, close } = await freshDb()));
  afterEach(async () => close());

  it("links every unlinked 40 Oak package, keeps hand-linked ones, and reports shared lines", async () => {
    const [job] = await db.insert(jobs).values({ jobtreadJobId: "22Pfc8kNyuHu", name: "40 Oak St", jobCode: "OAK" }).returning();
    const items = [...fortyOak, ...fortyOakMore];
    const stub = (async () => new Response(JSON.stringify({ job: { costItems: { nodes: items, nextPage: null } } }))) as unknown as typeof fetch;
    await syncJobBudget(db, testConfig({ JOBTREAD_GRANT_KEY: "k" }), job.id, stub);

    // Packages as Airtable has them for 40 Oak (plus one already linked by hand).
    const mk = (packageCode: string, trade: string, csiDivision: string) => ({ jobId: job.id, packageCode, trade, csiDivision });
    const pkgs = await db
      .insert(packages)
      .values([
        mk("OAK-07B", "Insulation", "07"),
        mk("OAK-07C", "Roofing", "07"),
        mk("OAK-07D", "Framing, Siding, Walls", "07"),
        mk("OAK-07E", "Other", "07"),
        mk("OAK-06", "Framing, Siding, Walls", "06"),
        mk("OAK-31", "Excavation", "31"),
        mk("OAK-27", "Low Voltage / Fire Alarm", "27"),
        mk("OAK-28", "Low Voltage / Fire Alarm", "28"),
        mk("OAK-01", "Other", "01"),
        mk("OAK-32", "Landscaping", "32"),
      ])
      .returning();
    const landscaping = pkgs.find((p) => p.packageCode === "OAK-32")!;
    const [gc] = await db.select().from(budgetLines).where(eq(budgetLines.lineName, "General Conditions"));
    await setPackageBudgetLines(db, landscaping.id, [gc.id]); // a deliberate hand choice: must be kept

    const report = await applySuggestedBudgets(db, job.id);
    const applied = Object.fromEntries(report.applied.map((a) => [a.packageCode, [a.lines, a.total, a.basis]]));
    expect(applied).toEqual({
      "OAK-06": [["06 10 00 Rough Carpentry"], 1578842, "name"],
      "OAK-07B": [["07 22 00 Thermal Insulation & Firestopping", "07 81 00 Fireproofing"], 391856, "name"],
      "OAK-07C": [["07 50 00 Roofing"], 393866, "name"],
      "OAK-07D": [["07 46 00 Siding"], 333850, "name"],
      "OAK-07E": [["07 10 00 Dampproofing / Waterproofing"], 22379, "division"],
      "OAK-27": [["26 00 00 Electrical & Fire Alarm"], 1532727, "name"],
      "OAK-28": [["26 00 00 Electrical & Fire Alarm"], 1532727, "name"],
      "OAK-31": [["31 00 00 Sitework"], 850000, "name"],
    });
    expect(report.kept).toEqual(["OAK-32"]);
    expect(report.noSuggestion).toEqual(["OAK-01"]);
    expect(report.shared).toEqual([{ line: "26 00 00 Electrical & Fire Alarm", packages: ["OAK-27", "OAK-28"] }]);

    // Budgets are stored on the packages; the hand-linked one is untouched.
    const budgets = Object.fromEntries((await db.select().from(packages)).map((p) => [p.packageCode, p.budgetCost]));
    expect(budgets["OAK-07B"]).toBe("391856.00");
    expect(budgets["OAK-32"]).toBe("715111.00");
    expect(budgets["OAK-01"]).toBeNull();

    // Running it again changes nothing: every package now has lines.
    const again = await applySuggestedBudgets(db, job.id);
    expect(again.applied).toEqual([]);
    expect(again.kept).toHaveLength(9);
  });

  it("skips cancelled packages and doesn't count their lines as shared", async () => {
    const [job] = await db.insert(jobs).values({ jobtreadJobId: "22Pfc8kNyuHu", name: "40 Oak St", jobCode: "40OAK" }).returning();
    const items = [...fortyOak, ...fortyOakMore];
    const stub = (async () => new Response(JSON.stringify({ job: { costItems: { nodes: items, nextPage: null } } }))) as unknown as typeof fetch;
    await syncJobBudget(db, testConfig({ JOBTREAD_GRANT_KEY: "k" }), job.id, stub);

    // 40OAK-33 (site utilities) was folded into 40OAK-31 after being linked to the Sitework line.
    const [earthwork, utilities] = await db
      .insert(packages)
      .values([
        { jobId: job.id, packageCode: "40OAK-31", trade: "Excavation", csiDivision: "31" },
        { jobId: job.id, packageCode: "40OAK-33", trade: "Excavation", csiDivision: "33" },
      ])
      .returning();
    const [sitework] = await db.select().from(budgetLines).where(eq(budgetLines.lineName, "31 00 00 Sitework"));
    await setPackageBudgetLines(db, utilities.id, [sitework.id]);
    await db.update(packages).set({ status: "cancelled" }).where(eq(packages.id, utilities.id));

    const report = await applySuggestedBudgets(db, job.id);
    expect(report.applied).toEqual([
      { packageCode: "40OAK-31", lines: ["31 00 00 Sitework"], total: 850000, basis: "name" },
    ]);
    expect(report.cancelled).toEqual(["40OAK-33"]);
    expect(report.kept).toEqual([]);
    expect(report.shared).toEqual([]);
    const [after] = await db.select().from(packages).where(eq(packages.id, earthwork.id));
    expect(after.budgetCost).toBe("850000.00");
  });
});
