import { and, eq, inArray, isNull, ne, notInArray, sql } from "drizzle-orm";
import type { Config } from "../config";
import type { ApplySuggestedReport } from "@shared/api";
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
             WHERE pbl.package_id IN (${sql.join(
               packageIds.map((id) => sql`${id}`),
               sql`, `,
             )})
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
    await recomputePackageBudgets(
      tx,
      linked.map((p) => p.id),
    );

    const totals = items.reduce((t, i) => ({ cost: t.cost + (i.cost ?? 0), price: t.price + (i.price ?? 0) }), {
      cost: 0,
      price: 0,
    });
    return {
      lines: items.length,
      removed: removed.length,
      cost: Math.round(totals.cost * 100) / 100,
      price: Math.round(totals.price * 100) / 100,
    };
  });
}

/** Words too generic to tie a trade to a budget line ("Other", "Site Work", "Materials"). */
const STOP_WORDS = new Set(["other", "work", "works", "materials", "material", "general", "misc", "labor", "services"]);

const words = (s: string | null | undefined) =>
  new Set(
    (s ?? "")
      .toLowerCase()
      .replace(/[^a-z ]+/g, " ")
      .split(" ")
      .filter((w) => w.length >= 4 && !STOP_WORDS.has(w)),
  );

type SuggestLine = {
  id: number;
  lineName: string;
  costCodeName: string | null;
  csiDivision: string | null;
  removedAt: Date | null;
};

export interface Suggestion {
  lineIds: number[];
  /** "name": the trade matched the cost code or line name; "division": only the CSI division did. */
  basis: "name" | "division" | "none";
}

/**
 * Budget lines that probably belong to a package. A suggestion only: people
 * confirm (one package at a time, or all at once from the job page).
 *
 * 1. Lines whose cost code or name shares words with the trade ("Insulation"
 *    ↔ cost code INSULATION). If any of those are in the package's CSI
 *    division, only those count (Framing in 06 → Rough Carpentry, not the
 *    steel and siding that share the FRAMING code). Then only the lines
 *    sharing the most words ("Low Voltage / Fire Alarm" → "Electrical & Fire
 *    Alarm", not every line that says "fire").
 * 2. Otherwise, lines in the package's division that no other package has
 *    `claimed`, so a catch-all package ("Other", 07) doesn't double-count the
 *    insulation, roofing and siding already linked elsewhere.
 */
export function suggestForPackage(
  pkg: { trade: string; csiDivision: string | null },
  lines: SuggestLine[],
  claimed: ReadonlySet<number> = new Set(),
): Suggestion {
  const tradeWords = words(pkg.trade);
  const live = lines.filter((l) => !l.removedAt);
  const sameDivision = (l: SuggestLine) => Boolean(pkg.csiDivision) && l.csiDivision === pkg.csiDivision;
  const overlap = (l: SuggestLine) => {
    const lineWords = new Set([...words(l.costCodeName), ...words(l.lineName)]);
    return [...tradeWords].filter((w) => lineWords.has(w)).length;
  };

  const named = live.filter((l) => overlap(l) > 0);
  if (named.length) {
    const inDivision = named.filter(sameDivision);
    const pool = inDivision.length ? inDivision : named;
    const best = Math.max(...pool.map(overlap));
    return { lineIds: pool.filter((l) => overlap(l) === best).map((l) => l.id), basis: "name" };
  }
  const byDivision = live.filter((l) => sameDivision(l) && !claimed.has(l.id));
  return { lineIds: byDivision.map((l) => l.id), basis: byDivision.length ? "division" : "none" };
}

/** Suggested line IDs for one package (the package page's "Use these"). */
export function suggestBudgetLines(
  pkg: { trade: string; csiDivision: string | null },
  lines: SuggestLine[],
  claimed: ReadonlySet<number> = new Set(),
): number[] {
  return suggestForPackage(pkg, lines, claimed).lineIds;
}

export type { ApplySuggestedReport };

/**
 * Link suggested budget lines to every package of a job that has none linked
 * yet. Name-based suggestions go first; division fallbacks then skip lines
 * already linked to another package. Packages someone linked by hand are kept.
 * Cancelled packages are skipped, and lines linked to them don't count as taken.
 */
export async function applySuggestedBudgets(db: Db, jobId: number): Promise<ApplySuggestedReport> {
  const all = await db.select().from(packages).where(eq(packages.jobId, jobId));
  const pkgs = all.filter((p) => p.status !== "cancelled");
  const lines = await db.select().from(budgetLines).where(eq(budgetLines.jobId, jobId));
  const links = pkgs.length
    ? await db
        .select()
        .from(packageBudgetLines)
        .where(
          inArray(
            packageBudgetLines.packageId,
            pkgs.map((p) => p.id),
          ),
        )
    : [];
  const linkedPkgs = new Set(links.map((l) => l.packageId));
  const claimed = new Set(links.map((l) => l.budgetLineId));
  const lineById = new Map(lines.map((l) => [l.id, l]));
  const report: ApplySuggestedReport = {
    at: new Date().toISOString(),
    applied: [],
    kept: [],
    noSuggestion: [],
    shared: [],
    cancelled: all
      .filter((p) => p.status === "cancelled")
      .map((p) => p.packageCode)
      .sort(),
  };

  const targets = pkgs.filter((p) => {
    if (linkedPkgs.has(p.id)) report.kept.push(p.packageCode);
    return !linkedPkgs.has(p.id);
  });
  const byName = targets.map((p) => ({ p, s: suggestForPackage(p, lines) })).filter((x) => x.s.basis === "name");
  const rest = targets.filter((p) => !byName.some((x) => x.p.id === p.id));

  const apply = async (p: (typeof pkgs)[number], s: Suggestion) => {
    if (s.basis === "none" || !s.lineIds.length) {
      report.noSuggestion.push(p.packageCode);
      return;
    }
    const { budgetCost } = await setPackageBudgetLines(db, p.id, s.lineIds);
    s.lineIds.forEach((id) => claimed.add(id));
    report.applied.push({
      packageCode: p.packageCode,
      lines: s.lineIds.map((id) => lineById.get(id)!.lineName),
      total: budgetCost ?? 0,
      basis: s.basis,
    });
  };

  for (const { p, s } of byName) await apply(p, s);
  // Division fallbacks see the lines claimed above.
  for (const p of rest) await apply(p, suggestForPackage(p, lines, claimed));

  const after = pkgs.length
    ? await db
        .select({ line: budgetLines.lineName, pkg: packages.packageCode })
        .from(packageBudgetLines)
        .innerJoin(budgetLines, eq(budgetLines.id, packageBudgetLines.budgetLineId))
        .innerJoin(packages, eq(packages.id, packageBudgetLines.packageId))
        .where(and(eq(packages.jobId, jobId), ne(packages.status, "cancelled")))
    : [];
  const pkgsByLine = new Map<string, string[]>();
  for (const r of after) pkgsByLine.set(r.line, [...(pkgsByLine.get(r.line) ?? []), r.pkg]);
  report.shared = [...pkgsByLine]
    .filter(([, ps]) => ps.length > 1)
    .map(([line, ps]) => ({ line, packages: ps.sort() }));
  report.applied.sort((a, b) => a.packageCode.localeCompare(b.packageCode));
  report.noSuggestion.sort();
  report.kept.sort();
  return report;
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
    const [after] = await tx
      .select({ budgetCost: packages.budgetCost })
      .from(packages)
      .where(eq(packages.id, packageId));
    return { lines: valid.length, budgetCost: after.budgetCost === null ? null : Number(after.budgetCost) };
  });
}
