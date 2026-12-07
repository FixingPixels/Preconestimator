import { and, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import type { Config } from "../config";
import type { Db } from "../db/client";
import { budgetLines, jobs, packageBudgetLines, packages } from "../db/schema";
import { paveQuery } from "./jobtread";

/**
 * Mirrors a job's budget from JobTread: its own cost items, not the ones that
 * belong to bid requests, purchase orders or other documents. JobTread stays
 * the source; lines are keyed by JobTread cost item ID, and a line that
 * disappears there is marked removed rather than deleted, so package links
 * and history survive.
 */

const PAGE_SIZE = 100;

export interface PaveCostItem {
  id: string;
  name: string;
  description: string | null;
  cost: number | null;
  price: number | null;
  costGroup: { id: string; name: string; parentCostGroup: { name: string } | null } | null;
  costCode: { name: string | null; number: string | null } | null;
  costType: { name: string | null } | null;
}

/** "31 00 00 Sitework" → "31"; "04 Masonry" → "04"; otherwise null. */
export function csiDivisionOf(...names: Array<string | null | undefined>): string | null {
  for (const name of names) {
    const m = name?.trim().match(/^(\d{2})(?:\s|$)/);
    if (m && Number(m[1]) >= 1 && Number(m[1]) <= 49) return m[1];
  }
  return null;
}

export function mapCostItem(item: PaveCostItem, sortOrder: number) {
  const group = item.costGroup;
  const groupPath = group ? [group.parentCostGroup?.name, group.name].filter(Boolean).join(" > ") : null;
  return {
    jobtreadCostItemId: item.id,
    lineName: item.name,
    description: item.description?.trim() || null,
    costGroup: groupPath,
    costCode: item.costCode?.number ?? null,
    costCodeName: item.costCode?.name ?? null,
    costType: item.costType?.name ?? null,
    csiDivision: csiDivisionOf(item.name, group?.name, group?.parentCostGroup?.name),
    budgetCost: (item.cost ?? 0).toFixed(2),
    budgetPrice: (item.price ?? 0).toFixed(2),
    sortOrder,
  };
}

async function fetchJobBudget(c: Config, jobtreadJobId: string, fetchImpl: typeof fetch): Promise<PaveCostItem[]> {
  const out: PaveCostItem[] = [];
  let page: string | null = null;
  do {
    const data: { job: { costItems: { nodes: PaveCostItem[]; nextPage: string | null } } | null } = await paveQuery(
      c,
      {
        job: {
          $: { id: jobtreadJobId },
          costItems: {
            $: { where: [["document", "id"], null], size: PAGE_SIZE, ...(page ? { page } : {}) },
            nodes: {
              id: {},
              name: {},
              description: {},
              cost: {},
              price: {},
              costGroup: { id: {}, name: {}, parentCostGroup: { name: {} } },
              costCode: { name: {}, number: {} },
              costType: { name: {} },
            },
            nextPage: {},
          },
        },
      },
      fetchImpl,
    );
    if (!data.job) throw new Error(`JobTread job ${jobtreadJobId} not found`);
    out.push(...data.job.costItems.nodes);
    page = data.job.costItems.nextPage;
  } while (page);
  return out;
}

/** A package linked to budget lines budgets the sum of their cost (removed lines excluded). */
export async function recomputePackageBudgets(db: Pick<Db, "execute">, packageIds: number[]) {
  if (!packageIds.length) return;
  await db.execute(sql`
    UPDATE packages p
       SET budget_cost = s.total, updated_at = now()
      FROM (SELECT pbl.package_id, coalesce(sum(bl.budget_cost) FILTER (WHERE bl.removed_at IS NULL), 0) AS total
              FROM package_budget_lines pbl JOIN budget_lines bl ON bl.id = pbl.budget_line_id
             WHERE pbl.package_id IN (${sql.join(packageIds.map((id) => sql`${id}`), sql`, `)})
             GROUP BY pbl.package_id) s
     WHERE p.id = s.package_id`);
}

export async function syncJobBudget(db: Db, c: Config, jobId: number, fetchImpl: typeof fetch = fetch) {
  const [job] = await db.select().from(jobs).where(eq(jobs.id, jobId));
  if (!job) throw new Error(`Job ${jobId} not found`);
  if (!job.jobtreadJobId) throw new Error(`${job.name} isn't linked to a JobTread job`);

  const items = await fetchJobBudget(c, job.jobtreadJobId, fetchImpl);
  const now = new Date();

  return db.transaction(async (tx) => {
    for (const [i, item] of items.entries()) {
      const line = mapCostItem(item, i);
      await tx
        .insert(budgetLines)
        .values({ ...line, jobId })
        .onConflictDoUpdate({
          target: budgetLines.jobtreadCostItemId,
          set: { ...line, removedAt: null, updatedAt: now },
        });
    }

    const seen = items.map((i) => i.id);
    const removed = await tx
      .update(budgetLines)
      .set({ removedAt: now, updatedAt: now })
      .where(
        and(
          eq(budgetLines.jobId, jobId),
          isNull(budgetLines.removedAt),
          sql`${budgetLines.jobtreadCostItemId} IS NOT NULL`,
          seen.length ? notInArray(budgetLines.jobtreadCostItemId, seen) : sql`true`,
        ),
      )
      .returning({ id: budgetLines.id });

    await tx.update(jobs).set({ budgetSyncedAt: now }).where(eq(jobs.id, jobId));

    // Packages linked to this job's lines follow the new figures.
    const linked = await tx
      .selectDistinct({ id: packageBudgetLines.packageId })
      .from(packageBudgetLines)
      .innerJoin(packages, eq(packages.id, packageBudgetLines.packageId))
      .where(eq(packages.jobId, jobId));
    await recomputePackageBudgets(tx, linked.map((p) => p.id));

    const totals = items.reduce((t, i) => ({ cost: t.cost + (i.cost ?? 0), price: t.price + (i.price ?? 0) }), { cost: 0, price: 0 });
    return { lines: items.length, removed: removed.length, cost: Math.round(totals.cost * 100) / 100, price: Math.round(totals.price * 100) / 100 };
  });
}

const words = (s: string | null | undefined) =>
  (s ?? "")
    .toLowerCase()
    .replace(/[^a-z ]+/g, " ")
    .split(" ")
    .filter((w) => w.length >= 4);

/**
 * Budget lines that probably belong to a package. Lines whose cost code or
 * name shares a word with the trade ("Insulation" ↔ cost code INSULATION)
 * come first, same CSI division ranking higher; only if none do, lines in the
 * package's division. A division alone is too broad when names match: 07
 * holds insulation, roofing and siding. A suggestion only: people confirm.
 */
export function suggestBudgetLines(
  pkg: { trade: string; csiDivision: string | null },
  lines: Array<{ id: number; lineName: string; costCodeName: string | null; csiDivision: string | null; removedAt: Date | null }>,
): number[] {
  const tradeWords = new Set(words(pkg.trade));
  const live = lines.filter((l) => !l.removedAt);
  const sameDivision = (l: (typeof lines)[number]) => Boolean(pkg.csiDivision) && l.csiDivision === pkg.csiDivision;
  const named = live.filter((l) => [...words(l.costCodeName), ...words(l.lineName)].some((w) => tradeWords.has(w)));
  if (named.length) {
    return [...named].sort((a, b) => Number(sameDivision(b)) - Number(sameDivision(a))).map((l) => l.id);
  }
  return live.filter(sameDivision).map((l) => l.id);
}

/** Replace a package's budget lines, then re-total it. Lines must belong to the package's job. */
export async function setPackageBudgetLines(db: Db, packageId: number, lineIds: number[]) {
  return db.transaction(async (tx) => {
    const [pkg] = await tx.select().from(packages).where(eq(packages.id, packageId));
    if (!pkg) throw new Error("Package not found");
    const valid = lineIds.length
      ? await tx
          .select({ id: budgetLines.id })
          .from(budgetLines)
          .where(and(eq(budgetLines.jobId, pkg.jobId), inArray(budgetLines.id, lineIds)))
      : [];
    if (valid.length !== new Set(lineIds).size) throw new Error("Some budget lines aren't on this job");

    await tx.delete(packageBudgetLines).where(eq(packageBudgetLines.packageId, packageId));
    if (valid.length) await tx.insert(packageBudgetLines).values(valid.map((l) => ({ packageId, budgetLineId: l.id })));
    // With no lines linked, the package keeps the budget typed in by hand.
    if (valid.length) await recomputePackageBudgets(tx, [packageId]);
    const [after] = await tx.select({ budgetCost: packages.budgetCost }).from(packages).where(eq(packages.id, packageId));
    return { lines: valid.length, budgetCost: after.budgetCost === null ? null : Number(after.budgetCost) };
  });
}
