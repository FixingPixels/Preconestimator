import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import type { AppEnv } from "../app";
import { bidDocuments, bidLineItems, bids, budgetLines, jobs, packageBudgetLines, packages, syncState, vendors } from "../db/schema";
import type { Db } from "../db/client";
import { setPackageBudgetLines, suggestBudgetLines } from "../integrations/jobtread-budget";
import { queueAirtableSync } from "../integrations/airtable-sync";
import { enqueue } from "../tasks/queue";
import { acceptUpload, deleteBid, deleteUpload, DeleteError, MAX_UPLOAD_BYTES, UploadError } from "../bids/intake";
import type { BidExtraction } from "../bids/extraction";
import type {
  ApplySuggestedReport,
  BidView,
  BudgetLineView,
  JobBudget,
  DocumentView,
  JobDetail,
  JobSummary,
  LineView,
  PackageDetail,
  PackageSummary,
  VendorOption,
} from "@shared/api";

const num = (v: string | null | undefined) => (v === null || v === undefined ? null : Number(v));
const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);
const day = (d: string | null | undefined) => (d ? String(d).slice(0, 10) : null);

function documentView(d: typeof bidDocuments.$inferSelect): DocumentView {
  const x = d.extraction as BidExtraction | null;
  return {
    id: d.id,
    fileName: d.fileName,
    sizeBytes: d.sizeBytes,
    extractionStatus: d.extractionStatus,
    error: d.error,
    warnings: d.warnings ?? [],
    quoteNumber: d.quoteNumber,
    quoteDate: day(d.quoteDate),
    validUntil: day(d.validUntil),
    validityTerms: x?.quote.validityTerms ?? null,
    statedTotal: num(d.statedTotal),
    computedTotal: num(d.computedTotal),
    createdAt: iso(d.createdAt)!,
    extractedAt: iso(d.extractedAt),
    canRetry: d.extractionStatus === "failed" && d.fileData !== null,
  };
}

const PackageInput = z.object({
  trade: z.string().trim().min(1),
  csiDivision: z
    .string()
    .trim()
    .regex(/^\d{2}$/, "CSI division is two digits, e.g. 07"),
  budgetCost: z.number().nonnegative().nullable().optional(),
  dueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  scopeSummary: z.string().trim().max(2000).nullable().optional(),
});

export function jobRoutes() {
  const r = new Hono<AppEnv>();

  r.get("/jobs", async (c) => {
    const result = await c.var.db.execute(sql`
      SELECT j.id, j.name, j.number, j.address, j.city, j.job_code, j.status, j.last_synced_at,
             count(DISTINCT p.id) FILTER (WHERE p.status <> 'cancelled')::int AS packages,
             count(b.id) FILTER (WHERE b.status IN ('sent', 'followed_up'))::int AS bids_out,
             count(b.id) FILTER (WHERE b.status = 'received')::int AS bids_received,
             min(p.due_date) FILTER (WHERE p.status = 'out_to_bid' AND p.due_date >= current_date) AS next_due
        FROM jobs j
        LEFT JOIN packages p ON p.job_id = j.id
        LEFT JOIN bids b ON b.package_id = p.id
       GROUP BY j.id
       ORDER BY j.status, count(DISTINCT p.id) FILTER (WHERE p.status <> 'cancelled') DESC, NULLIF(regexp_replace(j.number, '\\D', '', 'g'), '')::int DESC NULLS LAST, j.name`);
    const out: JobSummary[] = result.rows.map((row: any) => ({
      id: row.id,
      name: row.name,
      number: row.number,
      address: row.address,
      city: row.city,
      jobCode: row.job_code,
      status: row.status,
      packages: row.packages,
      bidsOut: row.bids_out,
      bidsReceived: row.bids_received,
      nextDue: day(row.next_due),
      lastSyncedAt: iso(row.last_synced_at),
    }));
    return c.json(out);
  });

  /** Pull jobs and vendors from JobTread now instead of waiting for the half-hourly sync. */
  r.post("/jobtread/sync", async (c) => {
    if (!c.var.config.JOBTREAD_GRANT_KEY) return c.json({ error: "JobTread is not configured" }, 400);
    const id = await enqueue(c.var.db, "jobtread.sync", { requestedBy: c.var.user!.email }, { priority: 10 });
    return c.json({ id });
  });

  r.get("/jobs/:id", async (c) => {
    const db = c.var.db;
    const id = Number(c.req.param("id"));
    const [job] = await db.select().from(jobs).where(eq(jobs.id, id));
    if (!job) return c.json({ error: "Job not found" }, 404);
    const pk = await db.execute(sql`
      SELECT p.*, count(b.id)::int AS bid_count,
             min(b.bid_amount) FILTER (WHERE b.status = 'received') AS low_bid,
             (SELECT count(*)::int FROM package_budget_lines pbl WHERE pbl.package_id = p.id) AS budget_line_count
        FROM packages p LEFT JOIN bids b ON b.package_id = p.id
       WHERE p.job_id = ${id}
       GROUP BY p.id ORDER BY p.package_code`);
    const detail: JobDetail = {
      id: job.id,
      name: job.name,
      number: job.number,
      address: job.address,
      jobCode: job.jobCode,
      jobtreadJobId: job.jobtreadJobId,
      status: job.status,
      packages: pk.rows.map((p: any) => packageSummary(p)),
      budget: await loadJobBudget(db, job.id, job.budgetSyncedAt),
    };
    return c.json(detail);
  });

  /** Pull this job's budget from JobTread now (it also refreshes every 3 hours while the job is bidding). */
  r.post("/jobs/:id/budget/sync", async (c) => {
    if (!c.var.config.JOBTREAD_GRANT_KEY) return c.json({ error: "JobTread is not configured" }, 400);
    const id = Number(c.req.param("id"));
    const [job] = await c.var.db.select().from(jobs).where(eq(jobs.id, id));
    if (!job) return c.json({ error: "Job not found" }, 404);
    if (!job.jobtreadJobId) return c.json({ error: "This job isn't linked to JobTread" }, 400);
    if (await budgetSyncPending(c.var.db, id)) return c.json({ queued: false, alreadyPending: true });
    const taskId = await enqueue(c.var.db, "jobtread.syncBudget", { jobId: id }, { priority: 10 });
    return c.json({ queued: true, taskId });
  });

  /**
   * Refresh the job's budget from JobTread, then link suggested lines to every
   * package that has none (packages already linked are kept).
   */
  r.post("/jobs/:id/budget/apply-suggested", async (c) => {
    const id = Number(c.req.param("id"));
    const [job] = await c.var.db.select().from(jobs).where(eq(jobs.id, id));
    if (!job) return c.json({ error: "Job not found" }, 404);
    if (!job.jobtreadJobId) return c.json({ error: "This job isn't linked to JobTread" }, 400);
    if (await taskPending(c.var.db, "budget.applySuggested", id)) return c.json({ queued: false, alreadyPending: true });
    const taskId = await enqueue(c.var.db, "budget.applySuggested", { jobId: id }, { priority: 10 });
    return c.json({ queued: true, taskId });
  });

  /** Choose which budget lines a package covers; its budget becomes their total cost. */
  r.put("/packages/:id/budget-lines", async (c) => {
    const body = z
      .object({ lineIds: z.array(z.number().int().positive()).max(500) })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "lineIds must be a list of budget line IDs" }, 400);
    try {
      return c.json(await setPackageBudgetLines(c.var.db, Number(c.req.param("id")), body.data.lineIds));
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  r.patch("/jobs/:id", async (c) => {
    const body = z
      .object({ jobCode: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{2,8}$/, "2–8 letters or digits") })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: body.error.issues[0].message }, 400);
    const id = Number(c.req.param("id"));
    const [clash] = await c.var.db
      .select({ id: jobs.id })
      .from(jobs)
      .where(and(eq(jobs.jobCode, body.data.jobCode), sql`${jobs.id} <> ${id}`));
    if (clash) return c.json({ error: "Another job already uses that code" }, 409);
    const [hasPackages] = await c.var.db.select({ id: packages.id }).from(packages).where(eq(packages.jobId, id)).limit(1);
    if (hasPackages) return c.json({ error: "The code is already used in package and bid IDs" }, 409);
    await c.var.db.update(jobs).set({ jobCode: body.data.jobCode, updatedAt: new Date() }).where(eq(jobs.id, id));
    return c.json({ ok: true });
  });

  r.post("/jobs/:id/packages", async (c) => {
    const db = c.var.db;
    const id = Number(c.req.param("id"));
    const body = PackageInput.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: body.error.issues[0].message }, 400);
    const [job] = await db.select().from(jobs).where(eq(jobs.id, id));
    if (!job) return c.json({ error: "Job not found" }, 404);
    if (!job.jobCode) return c.json({ error: "Set a job code first" }, 400);
    const packageCode = `${job.jobCode}-${body.data.csiDivision}`;
    const created = await db
      .insert(packages)
      .values({
        jobId: id,
        packageCode,
        trade: body.data.trade,
        csiDivision: body.data.csiDivision,
        budgetCost: body.data.budgetCost === null || body.data.budgetCost === undefined ? null : body.data.budgetCost.toFixed(2),
        dueDate: body.data.dueDate ?? null,
        scopeSummary: body.data.scopeSummary || null,
      })
      .onConflictDoNothing({ target: packages.packageCode })
      .returning({ id: packages.id });
    if (!created.length) return c.json({ error: `Package ${packageCode} already exists` }, 409);
    return c.json({ id: created[0].id, packageCode });
  });

  r.get("/trades", async (c) => {
    const result = await c.var.db.execute(
      sql`SELECT DISTINCT unnest(trades) AS trade FROM vendors WHERE active ORDER BY 1`,
    );
    return c.json(result.rows.map((row: any) => row.trade as string));
  });

  r.get("/packages/:id", async (c) => {
    const db = c.var.db;
    const id = Number(c.req.param("id"));
    const [row] = await db
      .select({ pkg: packages, job: jobs })
      .from(packages)
      .innerJoin(jobs, eq(jobs.id, packages.jobId))
      .where(eq(packages.id, id));
    if (!row) return c.json({ error: "Package not found" }, 404);

    const bidRows = await db
      .select({ bid: bids, vendor: vendors })
      .from(bids)
      .leftJoin(vendors, eq(vendors.id, bids.vendorId))
      .where(eq(bids.packageId, id))
      .orderBy(asc(bids.bidCode));
    const docs = await db
      .select()
      .from(bidDocuments)
      .where(eq(bidDocuments.packageId, id))
      .orderBy(desc(bidDocuments.createdAt));
    // The current document of each bid: its latest one not superseded.
    const currentDoc = new Map<number, typeof bidDocuments.$inferSelect>();
    for (const d of docs) if (d.bidId && !d.supersededBy && !currentDoc.has(d.bidId)) currentDoc.set(d.bidId, d);
    const docIds = [...currentDoc.values()].map((d) => d.id);
    const lines = docIds.length
      ? await db
          .select()
          .from(bidLineItems)
          .where(inArray(bidLineItems.bidDocumentId, docIds))
          .orderBy(asc(bidLineItems.sortOrder))
      : [];

    const bidViews: BidView[] = bidRows.map(({ bid, vendor }) => {
      const doc = currentDoc.get(bid.id) ?? null;
      const x = (doc?.extraction ?? null) as BidExtraction | null;
      return {
        id: bid.id,
        bidCode: bid.bidCode,
        vendorId: bid.vendorId,
        vendorName: bid.vendorName,
        inJobTread: Boolean(vendor?.jobtreadAccountId),
        coiExpires: day(vendor?.coiExpires),
        contactName: bid.contactName,
        email: bid.email,
        status: bid.status,
        receivedDate: day(bid.receivedDate),
        bidAmount: num(bid.bidAmount),
        unsolicited: bid.unsolicited,
        paymentTerms: x?.paymentTerms ?? null,
        addressedTo: x?.addressedTo ?? null,
        inclusions: x?.inclusions ?? [],
        exclusions: x?.exclusions ?? [],
        document: doc ? documentView(doc) : null,
        lines: lines
          .filter((l) => doc && l.bidDocumentId === doc.id)
          .map(
            (l): LineView => ({
              variant: l.variant,
              kind: l.kind,
              section: l.section,
              area: l.label,
              description: l.description,
              spec: l.spec,
              thickness: l.thickness,
              quantity: num(l.quantity),
              unit: l.unit,
              unitPrice: num(l.unitPrice),
              extendedPrice: num(l.extendedPrice),
            }),
          ),
      };
    });

    const tradeVendors: VendorOption[] = (
      await db
        .select({ id: vendors.id, name: vendors.name, coiExpires: vendors.coiExpires })
        .from(vendors)
        .where(and(eq(vendors.active, true), sql`${row.pkg.trade} = ANY(${vendors.trades})`))
        .orderBy(asc(vendors.name))
    ).map((v) => ({ id: v.id, name: v.name, coiExpires: day(v.coiExpires) }));

    const received = bidViews.filter((b) => b.bidAmount !== null).map((b) => b.bidAmount!);
    const jobBudget = await loadJobBudget(db, row.job.id, row.job.budgetSyncedAt);
    const budgetLineIds = jobBudget.lines.filter((l) => l.packages.some((p) => p.id === id)).map((l) => l.id);
    const suggestedLineIds = suggestBudgetLines(
      row.pkg,
      jobBudget.lines.map((l) => ({
        id: l.id,
        lineName: l.name,
        costCodeName: l.costCodeName,
        csiDivision: l.csiDivision,
        removedAt: l.removed ? new Date() : null,
      })),
      // A division-only suggestion skips lines other (live) packages already count.
      new Set(jobBudget.lines.filter((l) => l.packages.some((p) => p.id !== id && !p.cancelled)).map((l) => l.id)),
    );
    const detail: PackageDetail = {
      package: {
        ...packageSummary({
          ...row.pkg,
          bid_count: bidViews.length,
          low_bid: received.length ? Math.min(...received) : null,
          budget_line_count: budgetLineIds.length,
        }),
        jobId: row.job.id,
        jobName: row.job.name,
        jobCode: row.job.jobCode,
      },
      bids: bidViews,
      pending: docs.filter((d) => !d.bidId).map(documentView),
      vendors: tradeVendors,
      jobBudget,
      budgetLineIds,
      suggestedLineIds,
    };
    return c.json(detail);
  });

  r.post(
    "/packages/:id/documents",
    bodyLimit({ maxSize: MAX_UPLOAD_BYTES + 1024 * 1024, onError: (c) => c.json({ error: "The file is larger than 25 MB." }, 413) }),
    async (c) => {
    const body = await c.req.parseBody();
    const file = body.file;
    if (!(file instanceof File)) return c.json({ error: "Choose a PDF to upload" }, 400);
    const vendorId = body.vendorId ? Number(body.vendorId) : null;
    try {
      const result = await acceptUpload(c.var.db, {
        packageId: Number(c.req.param("id")),
        fileName: file.name,
        data: Buffer.from(await file.arrayBuffer()),
        vendorId: Number.isFinite(vendorId) ? vendorId : null,
        userId: c.var.user!.id,
      });
      return c.json(result);
    } catch (err) {
      if (err instanceof UploadError) return c.json({ error: err.message }, 400);
      throw err;
    }
  },
  );

  /** Read a failed upload again (only while its file is still held). */
  /** Remove a bid (and its files and lines) from the app. Drive and JobTread are not touched. */
  r.delete("/bids/:id", async (c) => {
    try {
      const result = await deleteBid(c.var.db, Number(c.req.param("id")), c.var.user!.id);
      // Airtable keeps its row (records are never deleted there); the sync notes nothing to push.
      await queueAirtableSync(c.var.db, c.var.config, `bid ${result.bidCode} deleted`);
      return c.json(result);
    } catch (err) {
      if (err instanceof DeleteError) return c.json({ error: err.message }, 409);
      throw err;
    }
  });

  /** Remove an upload that never became a bid (waiting or failed). */
  r.delete("/documents/:id", async (c) => {
    try {
      return c.json(await deleteUpload(c.var.db, Number(c.req.param("id")), c.var.user!.id));
    } catch (err) {
      if (err instanceof DeleteError) return c.json({ error: err.message }, 409);
      throw err;
    }
  });

  r.post("/documents/:id/retry", async (c) => {
    const id = Number(c.req.param("id"));
    const [doc] = await c.var.db
      .select({ id: bidDocuments.id })
      .from(bidDocuments)
      .where(and(eq(bidDocuments.id, id), eq(bidDocuments.extractionStatus, "failed"), sql`${bidDocuments.fileData} IS NOT NULL`));
    if (!doc) return c.json({ error: "Nothing to retry: the document isn't failed or its file is gone" }, 404);
    await c.var.db.update(bidDocuments).set({ extractionStatus: "pending", error: null }).where(eq(bidDocuments.id, id));
    await enqueue(c.var.db, "bid.extract", { documentId: id }, { dedupeKey: `bid.extract:${id}:retry:${Date.now()}`, priority: 20 });
    return c.json({ ok: true });
  });

  return r;
}

function packageSummary(p: any): PackageSummary {
  return {
    id: p.id,
    packageCode: p.package_code ?? p.packageCode,
    trade: p.trade,
    csiDivision: p.csi_division ?? p.csiDivision ?? null,
    scopeSummary: p.scope_summary ?? p.scopeSummary ?? null,
    budgetCost: num(p.budget_cost ?? p.budgetCost),
    dueDate: day(p.due_date ?? p.dueDate),
    status: p.status,
    bidCount: p.bid_count ?? 0,
    lowBid: num(p.low_bid),
    budgetLineCount: p.budget_line_count ?? 0,
  };
}

/** True while a task of this type for this job is queued or running. */
async function taskPending(db: Db, type: string, jobId: number): Promise<boolean> {
  const result = await db.execute(sql`
    SELECT 1 FROM background_tasks
     WHERE type = ${type} AND status IN ('queued', 'running') AND (payload->>'jobId')::int = ${jobId}
     LIMIT 1`);
  return result.rows.length > 0;
}

const budgetSyncPending = (db: Db, jobId: number) => taskPending(db, "jobtread.syncBudget", jobId);

/** A job's budget lines in JobTread's order, each with the packages it is linked to. */
async function loadJobBudget(db: Db, jobId: number, syncedAt: Date | null): Promise<JobBudget> {
  const rows = await db
    .select({
      line: budgetLines,
      packageId: packages.id,
      packageCode: packages.packageCode,
      packageStatus: packages.status,
    })
    .from(budgetLines)
    .leftJoin(packageBudgetLines, eq(packageBudgetLines.budgetLineId, budgetLines.id))
    .leftJoin(packages, eq(packages.id, packageBudgetLines.packageId))
    .where(eq(budgetLines.jobId, jobId))
    .orderBy(asc(budgetLines.sortOrder), asc(budgetLines.id));

  const byId = new Map<number, BudgetLineView>();
  for (const { line, packageId, packageCode, packageStatus } of rows) {
    const view =
      byId.get(line.id) ??
      ({
        id: line.id,
        name: line.lineName,
        description: line.description,
        group: line.costGroup,
        costCode: line.costCode,
        costCodeName: line.costCodeName,
        costType: line.costType,
        csiDivision: line.csiDivision,
        cost: Number(line.budgetCost ?? 0),
        price: Number(line.budgetPrice ?? 0),
        removed: line.removedAt !== null,
        packages: [],
      } satisfies BudgetLineView);
    if (packageId !== null && packageCode !== null) view.packages.push({ id: packageId, packageCode, cancelled: packageStatus === "cancelled" });
    byId.set(line.id, view);
  }
  const lines = [...byId.values()];
  const live = lines.filter((l) => !l.removed);
  const round = (n: number) => Math.round(n * 100) / 100;
  return {
    syncedAt: iso(syncedAt),
    syncing: await budgetSyncPending(db, jobId),
    applying: await taskPending(db, "budget.applySuggested", jobId),
    lastApply:
      ((
        await db
          .select()
          .from(syncState)
          .where(eq(syncState.key, `budget.applied:${jobId}`))
      )[0]?.value as ApplySuggestedReport | undefined) ?? null,
    lines,
    totalCost: round(live.reduce((n, l) => n + l.cost, 0)),
    totalPrice: round(live.reduce((n, l) => n + l.price, 0)),
  };
}
