import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { Config } from "../config";
import type { AirtableSyncReport } from "@shared/api";
import type { Db } from "../db/client";
import { bidDocuments, bids, jobs, packageBudgetLines, packages, syncState, vendors } from "../db/schema";
import { enqueue } from "../tasks/queue";
import {
  airtableClient,
  airtableConfigured,
  F,
  TABLES,
  type AirtableClientOptions,
  type AirtableRecord,
  type Fields,
} from "./airtable";

/**
 * Keeps the Airtable Bid Request Tracker current with the bids Larkin Bids
 * receives and reads. One writer per field:
 *
 * - Airtable owns jobs, packages and invitations (bid-project-setup, bid-send):
 *   the app pulls them.
 * - The app owns everything from receiving a bid onward (Received Date, Bid
 *   Amount, quote fields, Inclusions / Exclusions, Status once Received): it
 *   pushes those.
 *
 * Never deletes an Airtable record, never writes a computed field (enforced in
 * the client) and never moves a bid's status backwards.
 */

// ---------------------------------------------------------------- statuses

type BidStatus = (typeof bids.$inferSelect)["status"];
type PackageStatus = (typeof packages.$inferSelect)["status"];

export const BID_STATUS_TO_AIRTABLE: Record<BidStatus, string> = {
  to_invite: "To Invite",
  drafted: "Drafted",
  sent: "Sent",
  followed_up: "Followed Up",
  received: "Received",
  declined: "Declined",
  no_response: "No Response",
  awarded: "Awarded",
  not_awarded: "Not Awarded",
};
export const BID_STATUS_FROM_AIRTABLE = Object.fromEntries(
  Object.entries(BID_STATUS_TO_AIRTABLE).map(([k, v]) => [v, k]),
) as Record<string, BidStatus>;

export const PACKAGE_STATUS_TO_AIRTABLE: Record<PackageStatus, string> = {
  draft: "Draft",
  out_to_bid: "Out to Bid",
  leveling: "Leveling",
  awarded: "Awarded",
  cancelled: "Cancelled",
};
export const PACKAGE_STATUS_FROM_AIRTABLE = Object.fromEntries(
  Object.entries(PACKAGE_STATUS_TO_AIRTABLE).map(([k, v]) => [v, k]),
) as Record<string, PackageStatus>;

/** Airtable statuses the app may overwrite with Received (blank included). */
const RECEIVED_MAY_REPLACE = new Set(["", "To Invite", "Drafted", "Sent", "Followed Up"]);

export function canWriteReceived(current: string | null | undefined): boolean {
  return RECEIVED_MAY_REPLACE.has(current ?? "");
}

/** How far along a bid is; decisions (declined, awarded...) are past Received. */
const RANK: Record<BidStatus, number> = {
  to_invite: 0,
  drafted: 1,
  sent: 2,
  followed_up: 3,
  received: 4,
  declined: 5,
  no_response: 5,
  awarded: 6,
  not_awarded: 6,
};

/**
 * Pull rule: take Airtable's status when it is further along, or when both
 * are decisions people make in Airtable (Declined vs No Response, Awarded vs
 * Not Awarded). Never move the app backwards (e.g. Received → Sent while
 * Airtable hasn't been pushed yet).
 */
export function pulledStatus(app: BidStatus, airtable: BidStatus | undefined): BidStatus {
  if (!airtable || airtable === app) return app;
  if (RANK[airtable] > RANK[app]) return airtable;
  if (RANK[airtable] === RANK[app] && RANK[app] >= 5) return airtable;
  return app;
}

/** Next `{Package ID}-{nn}` after the highest number among `codes`. */
export function nextBidCode(packageCode: string, codes: Iterable<string>): string {
  const prefix = `${packageCode}-`;
  let max = 0;
  for (const c of codes) {
    if (!c.startsWith(prefix)) continue;
    const n = Number(c.slice(prefix.length));
    if (Number.isInteger(n) && n > max) max = n;
  }
  return `${prefix}${String(max + 1).padStart(2, "0")}`;
}

// ---------------------------------------------------------------- value helpers

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const selectName = (v: unknown): string | null =>
  typeof v === "string" ? v : v && typeof v === "object" && "name" in v ? String((v as { name: unknown }).name) : null;
/** First record ID of a link field (the REST API returns ["rec..."]). */
const firstLink = (v: unknown): string | null =>
  Array.isArray(v) && v.length ? (typeof v[0] === "string" ? v[0] : ((v[0] as { id?: string }).id ?? null)) : null;
const day = (d: string | null | undefined) => (d ? String(d).slice(0, 10) : null);
const money = (n: number | null) => (n === null ? null : n.toFixed(2));

// ---------------------------------------------------------------- report

export type { AirtableSyncReport };

const emptyReport = (): AirtableSyncReport => ({
  at: new Date().toISOString(),
  ok: true,
  pulled: { packagesCreated: 0, packagesUpdated: 0, bidsCreated: 0, bidsUpdated: 0 },
  pushed: { created: 0, updated: 0, bidIdsChanged: 0 },
  skipped: [],
  notInAirtable: [],
});

const CURSOR_KEY = "airtable.pushCursor";
const REPORT_KEY = "airtable.lastRun";
const LOCK_KEY = "airtable.lock";
const LOCK_SECONDS = 300;

async function putState(db: Pick<Db, "insert">, key: string, value: unknown) {
  await db
    .insert(syncState)
    .values({ key, value })
    .onConflictDoUpdate({ target: syncState.key, set: { value, updatedAt: new Date() } });
}

export async function lastAirtableReport(db: Db): Promise<AirtableSyncReport | null> {
  const [row] = await db.select().from(syncState).where(eq(syncState.key, REPORT_KEY));
  return (row?.value as AirtableSyncReport) ?? null;
}

/** One sync at a time, even if a cron backup overlaps the in-process loop. */
async function acquireLock(db: Db, owner: string): Promise<boolean> {
  const until = new Date(Date.now() + LOCK_SECONDS * 1000).toISOString();
  const result = await db.execute(sql`
    INSERT INTO sync_state (key, value, updated_at) VALUES (${LOCK_KEY}, ${JSON.stringify({ owner, until })}::jsonb, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
     WHERE (sync_state.value->>'until')::timestamptz < now()
    RETURNING key`);
  return result.rows.length > 0;
}

async function releaseLock(db: Db, owner: string) {
  await db.execute(sql`DELETE FROM sync_state WHERE key = ${LOCK_KEY} AND value->>'owner' = ${owner}`);
}

// ---------------------------------------------------------------- the sync

interface AirtableData {
  jobs: AirtableRecord[];
  packages: AirtableRecord[];
  vendors: AirtableRecord[];
  bids: AirtableRecord[];
}

export async function syncAirtable(db: Db, c: Config, opts: AirtableClientOptions = {}): Promise<AirtableSyncReport> {
  const owner = `${process.pid}:${Date.now()}`;
  if (!(await acquireLock(db, owner))) {
    return { ...emptyReport(), skipped: [{ item: "Airtable sync", reason: "another sync is already running" }] };
  }
  const report = emptyReport();
  const runStart = new Date();
  try {
    const at = airtableClient(c, opts);
    // Read the four tables once, one after another (rate limit).
    const data: AirtableData = {
      jobs: await at.listAll(TABLES.jobs, [F.jobs.name, F.jobs.code, F.jobs.jobtreadId]),
      packages: await at.listAll(TABLES.packages, Object.values(F.packages)),
      vendors: await at.listAll(TABLES.vendors, Object.values(F.vendors)),
      bids: await at.listAll(TABLES.bids, Object.values(F.bids)),
    };
    const links = await pull(db, data, report);
    await push(db, at, data, links, report);
    await putState(db, CURSOR_KEY, { at: runStart.toISOString() });
    return report;
  } catch (err) {
    report.ok = false;
    report.error = err instanceof Error ? err.message : String(err);
    throw err;
  } finally {
    await putState(db, REPORT_KEY, report).catch(() => undefined);
    await releaseLock(db, owner).catch(() => undefined);
  }
}

interface Links {
  /** Airtable package record → app package. */
  packages: Map<string, { id: number; code: string }>;
  /** Airtable vendor record ↔ JobTread account ID. */
  vendorRecordByJobtread: Map<string, string>;
}

// ---------------------------------------------------------------- pull

async function pull(db: Db, data: AirtableData, report: AirtableSyncReport): Promise<Links> {
  // Jobs: match on job code; JobTread stays the source of jobs, so none are created.
  const appJobs = await db.select().from(jobs).where(isNotNull(jobs.jobCode));
  const jobByCode = new Map(appJobs.map((j) => [j.jobCode!, j]));
  const jobByRecord = new Map<string, number>();
  for (const r of data.jobs) {
    const code = str(r.fields[F.jobs.code]);
    const job = code ? jobByCode.get(code) : undefined;
    if (!job) {
      report.skipped.push({
        item: `Airtable job ${str(r.fields[F.jobs.name]) ?? r.id}${code ? ` (${code})` : ""}`,
        reason: code ? "no job in Larkin Bids has this job code" : "no job code in Airtable",
      });
      continue;
    }
    jobByRecord.set(r.id, job.id);
  }

  // Packages: upsert by package code; Airtable owns their fields.
  const matchedJobIds = [...new Set(jobByRecord.values())];
  const appPackages = matchedJobIds.length
    ? await db.select().from(packages).where(inArray(packages.jobId, matchedJobIds))
    : [];
  const pkgByCode = new Map(appPackages.map((p) => [p.packageCode, p]));
  const pkgByRecord = new Map(appPackages.filter((p) => p.airtableRecordId).map((p) => [p.airtableRecordId!, p]));
  const linkedBudget = new Set(
    (
      await db
        .selectDistinct({ id: packageBudgetLines.packageId })
        .from(packageBudgetLines)
        .where(appPackages.length ? inArray(packageBudgetLines.packageId, appPackages.map((p) => p.id)) : sql`false`)
    ).map((r) => r.id),
  );
  const links: Links = { packages: new Map(), vendorRecordByJobtread: new Map() };
  const seenCodes = new Set<string>();

  for (const r of data.packages) {
    const jobId = jobByRecord.get(firstLink(r.fields[F.packages.job]) ?? "");
    if (!jobId) continue; // its job is reported above
    const code = str(r.fields[F.packages.packageId]);
    if (!code) {
      report.skipped.push({ item: `Airtable package ${r.id}`, reason: "no Package ID" });
      continue;
    }
    seenCodes.add(code);
    const existing = pkgByRecord.get(r.id) ?? pkgByCode.get(code);
    if (existing && existing.jobId !== jobId) {
      report.skipped.push({ item: `Package ${code}`, reason: "belongs to a different job in Larkin Bids" });
      continue;
    }
    if (existing && existing.packageCode !== code) {
      report.skipped.push({
        item: `Package ${existing.packageCode}`,
        reason: `renamed to ${code} in Airtable; not renamed automatically`,
      });
    }

    const atBudget = num(r.fields[F.packages.budgetCost]);
    let budgetCost = existing?.budgetCost ?? null;
    if (existing && linkedBudget.has(existing.id)) {
      // Linked to JobTread budget lines: the app's figure stands; flag a difference.
      if (atBudget !== null && Math.abs(atBudget - Number(existing.budgetCost ?? 0)) > 0.5) {
        report.skipped.push({
          item: `Package ${existing.packageCode} budget`,
          reason: `Airtable says $${atBudget.toLocaleString("en-US")}, the linked JobTread lines total $${Number(existing.budgetCost ?? 0).toLocaleString("en-US")}; kept the JobTread figure`,
        });
      }
    } else if (atBudget !== null) {
      budgetCost = money(atBudget); // a blank Airtable budget never clears the app's
    }

    const values = {
      trade: selectName(r.fields[F.packages.trade]) ?? existing?.trade ?? "Other",
      csiDivision: str(r.fields[F.packages.division]),
      scopeSummary: str(r.fields[F.packages.scope]),
      budgetCost,
      dueDate: str(r.fields[F.packages.dueDate]),
      rfbDocId: str(r.fields[F.packages.rfbDoc]),
      status: PACKAGE_STATUS_FROM_AIRTABLE[selectName(r.fields[F.packages.status]) ?? ""] ?? existing?.status ?? "draft",
      airtableRecordId: r.id,
    };

    if (existing) {
      const changed = (Object.keys(values) as Array<keyof typeof values>).some(
        (k) => String(existing[k] ?? "") !== String(values[k] ?? ""),
      );
      if (changed) {
        await db.update(packages).set({ ...values, updatedAt: new Date() }).where(eq(packages.id, existing.id));
        report.pulled.packagesUpdated++;
      }
      links.packages.set(r.id, { id: existing.id, code: existing.packageCode });
    } else {
      const [created] = await db
        .insert(packages)
        .values({ ...values, jobId, packageCode: code })
        .returning({ id: packages.id });
      report.pulled.packagesCreated++;
      links.packages.set(r.id, { id: created.id, code });
    }
  }
  report.notInAirtable = appPackages
    .filter((p) => !seenCodes.has(p.packageCode) && !(p.airtableRecordId && links.packages.has(p.airtableRecordId)))
    .map((p) => p.packageCode)
    .sort();

  // Vendors: Airtable rows ↔ JobTread IDs ↔ app vendors. Never created here.
  const jobtreadByVendorRecord = new Map<string, string>();
  for (const r of data.vendors) {
    const jt = str(r.fields[F.vendors.jobtreadId]);
    if (!jt) continue;
    jobtreadByVendorRecord.set(r.id, jt);
    links.vendorRecordByJobtread.set(jt, r.id);
  }
  const appVendors = await db
    .select({ id: vendors.id, name: vendors.name, jobtreadAccountId: vendors.jobtreadAccountId })
    .from(vendors)
    .where(isNotNull(vendors.jobtreadAccountId));
  const appVendorByJobtread = new Map(appVendors.map((v) => [v.jobtreadAccountId!, v]));

  // Bids (invitations): upsert by Bid ID; Airtable owns these fields.
  const pkgIds = [...new Set([...links.packages.values()].map((p) => p.id))];
  const appBids = pkgIds.length ? await db.select().from(bids).where(inArray(bids.packageId, pkgIds)) : [];
  const byRecord = new Map(appBids.filter((b) => b.airtableRecordId).map((b) => [b.airtableRecordId!, b]));
  const byCode = new Map(appBids.map((b) => [b.bidCode, b]));
  const byPkgVendor = new Map(appBids.filter((b) => b.vendorId).map((b) => [`${b.packageId}:${b.vendorId}`, b]));
  const pkgCodeById = new Map([...links.packages.values()].map((p) => [p.id, p.code]));
  const atCodesByPkg = new Map<number, string[]>();
  for (const r of data.bids) {
    const pkg = links.packages.get(firstLink(r.fields[F.bids.package]) ?? "");
    const code = str(r.fields[F.bids.bidId]);
    if (pkg && code) atCodesByPkg.set(pkg.id, [...(atCodesByPkg.get(pkg.id) ?? []), code]);
  }

  const sorted = [...data.bids].sort((a, b) =>
    String(a.fields[F.bids.bidId] ?? "").localeCompare(String(b.fields[F.bids.bidId] ?? "")),
  );
  for (const r of sorted) {
    const pkg = links.packages.get(firstLink(r.fields[F.bids.package]) ?? "");
    if (!pkg) continue;
    const code = str(r.fields[F.bids.bidId]);
    if (!code) {
      report.skipped.push({ item: `Airtable bid ${r.id}`, reason: "no Bid ID" });
      continue;
    }
    const jt = jobtreadByVendorRecord.get(firstLink(r.fields[F.bids.vendor]) ?? "");
    const vendor = jt ? appVendorByJobtread.get(jt) : undefined;
    const lookupName = Array.isArray(r.fields[F.bids.vendorName]) ? str((r.fields[F.bids.vendorName] as unknown[])[0]) : null;

    // Match: record ID → Bid ID (same package, compatible vendor, not linked elsewhere) → package + vendor.
    let app = byRecord.get(r.id);
    if (!app) {
      const c = byCode.get(code);
      if (c && !c.airtableRecordId && c.packageId === pkg.id && (!c.vendorId || !vendor || c.vendorId === vendor.id)) app = c;
    }
    if (!app && vendor) {
      const c = byPkgVendor.get(`${pkg.id}:${vendor.id}`);
      if (c && !c.airtableRecordId) app = c;
    }

    // Airtable's Bid ID is authoritative. An unlinked app bid holding it gets a new number.
    const holder = byCode.get(code);
    if (holder && holder !== app) {
      if (holder.airtableRecordId || holder.packageId !== pkg.id) {
        report.skipped.push({ item: `Bid ${code}`, reason: "the Bid ID is already used by another bid in Larkin Bids" });
        continue;
      }
      const used = [...(atCodesByPkg.get(pkg.id) ?? []), ...[...byCode.keys()]];
      const fresh = nextBidCode(pkgCodeById.get(pkg.id)!, used);
      await db.update(bids).set({ bidCode: fresh }).where(eq(bids.id, holder.id));
      report.skipped.push({ item: `Bid ${code}`, reason: `Larkin Bids' ${holder.vendorName} bid renumbered to ${fresh} (Airtable uses ${code})` });
      byCode.delete(code);
      byCode.set(fresh, { ...holder, bidCode: fresh });
    }

    const invited = {
      contactName: str(r.fields[F.bids.contact]),
      email: str(r.fields[F.bids.email]),
      sentDate: str(r.fields[F.bids.sentDate]),
      followupsSent: num(r.fields[F.bids.followupsSent]) ?? 0,
      gmailThreadId: str(r.fields[F.bids.gmailThreadId]),
    };
    const atStatus = BID_STATUS_FROM_AIRTABLE[selectName(r.fields[F.bids.status]) ?? ""];

    if (app) {
      const next = {
        bidCode: code,
        airtableRecordId: r.id,
        ...(vendor && !app.vendorId ? { vendorId: vendor.id, vendorName: vendor.name } : {}),
        // Don't blank app values when the Airtable cell is empty.
        contactName: invited.contactName ?? app.contactName,
        email: invited.email ?? app.email,
        sentDate: invited.sentDate ?? day(app.sentDate),
        followupsSent: Math.max(invited.followupsSent, app.followupsSent),
        gmailThreadId: invited.gmailThreadId ?? app.gmailThreadId,
        status: pulledStatus(app.status, atStatus),
      };
      const changed = (Object.keys(next) as Array<keyof typeof next>).some(
        (k) => String((k === "sentDate" ? day(app!.sentDate) : app![k]) ?? "") !== String(next[k] ?? ""),
      );
      if (changed) {
        // updated_at is left alone: nothing the app pushes changed.
        await db.update(bids).set(next).where(eq(bids.id, app.id));
        report.pulled.bidsUpdated++;
      }
      byCode.delete(app.bidCode);
      byCode.set(code, { ...app, ...next } as typeof app);
    } else {
      const [created] = await db
        .insert(bids)
        .values({
          bidCode: code,
          packageId: pkg.id,
          vendorId: vendor?.id ?? null,
          vendorName: vendor?.name ?? lookupName ?? "Unknown vendor",
          ...invited,
          status: atStatus ?? "to_invite",
          airtableRecordId: r.id,
        })
        .returning();
      report.pulled.bidsCreated++;
      byCode.set(code, created);
      if (vendor) byPkgVendor.set(`${pkg.id}:${vendor.id}`, created);
    }
  }
  return links;
}

// ---------------------------------------------------------------- push

async function push(
  db: Db,
  at: ReturnType<typeof airtableClient>,
  data: AirtableData,
  links: Links,
  report: AirtableSyncReport,
) {
  const [cursorRow] = await db.select().from(syncState).where(eq(syncState.key, CURSOR_KEY));
  const cursor = new Date((cursorRow?.value as { at?: string } | undefined)?.at ?? 0);

  // Received bids changed since the last push, or never pushed, on packages that are in Airtable.
  const candidates = await db
    .select({ bid: bids, pkg: packages, vendor: vendors })
    .from(bids)
    .innerJoin(packages, eq(packages.id, bids.packageId))
    .leftJoin(vendors, eq(vendors.id, bids.vendorId))
    .where(
      and(
        isNotNull(packages.airtableRecordId),
        isNotNull(bids.receivedDate),
        or(gt(bids.updatedAt, cursor), isNull(bids.airtableRecordId)),
      ),
    )
    .orderBy(asc(bids.bidCode));
  // Only packages that still exist in Airtable (a row deleted there is left alone).
  const livePackageRecords = new Set(links.packages.keys());
  const live = candidates.filter((c) => livePackageRecords.has(c.pkg.airtableRecordId!));
  for (const c of candidates) {
    if (!livePackageRecords.has(c.pkg.airtableRecordId!)) {
      report.skipped.push({ item: `Bid ${c.bid.bidCode}`, reason: `package ${c.pkg.packageCode} is no longer in Airtable` });
    }
  }
  candidates.splice(0, candidates.length, ...live);
  if (!candidates.length) return;

  const docs = await db
    .select()
    .from(bidDocuments)
    .where(and(inArray(bidDocuments.bidId, candidates.map((c) => c.bid.id)), isNull(bidDocuments.supersededBy)))
    .orderBy(desc(bidDocuments.createdAt));
  const newestDoc = new Map<number, (typeof docs)[number]>();
  for (const d of docs) if (d.bidId && !newestDoc.has(d.bidId)) newestDoc.set(d.bidId, d);

  const atById = new Map(data.bids.map((r) => [r.id, r]));
  const atByCode = new Map(data.bids.map((r) => [str(r.fields[F.bids.bidId]) ?? "", r]));
  const jobtreadByVendorRecord = new Map([...links.vendorRecordByJobtread].map(([jt, rec]) => [rec, jt]));
  const atByPkgVendor = new Map(
    data.bids.map((r) => [
      `${firstLink(r.fields[F.bids.package])}:${jobtreadByVendorRecord.get(firstLink(r.fields[F.bids.vendor]) ?? "") ?? ""}`,
      r,
    ]),
  );
  const atCodesByPkgRecord = new Map<string, Set<string>>();
  for (const r of data.bids) {
    const p = firstLink(r.fields[F.bids.package]);
    const code = str(r.fields[F.bids.bidId]);
    if (p && code) atCodesByPkgRecord.set(p, new Set([...(atCodesByPkgRecord.get(p) ?? []), code]));
  }
  const appCodes = new Set(
    (
      await db
        .select({ code: bids.bidCode })
        .from(bids)
        .where(inArray(bids.packageId, [...new Set(candidates.map((c) => c.pkg.id))]))
    ).map((r) => r.code),
  );

  const updates: Array<{ bidId: number; appCode: string; record: AirtableRecord; fields: Fields }> = [];
  const creates: Array<{ bidId: number; appCode: string; code: string; fields: Fields }> = [];

  for (const { bid, pkg, vendor } of candidates) {
    const pkgRecord = pkg.airtableRecordId!;
    const doc = newestDoc.get(bid.id);
    // App-owned fields; empty values are left out so nothing is blanked.
    const owned: Fields = Object.fromEntries(
      Object.entries({
        [F.bids.receivedDate]: day(bid.receivedDate),
        [F.bids.bidAmount]: bid.bidAmount === null ? null : Number(bid.bidAmount),
        [F.bids.inclusionsExclusions]: bid.inclusionsExclusions,
        [F.bids.quoteNumber]: doc?.quoteNumber ?? null,
        [F.bids.quoteDate]: day(doc?.quoteDate),
        [F.bids.validUntil]: day(doc?.validUntil),
      }).filter(([, v]) => v !== null && v !== undefined && v !== ""),
    );

    const jt = vendor?.jobtreadAccountId ?? null;
    const byRecord = bid.airtableRecordId ? atById.get(bid.airtableRecordId) : undefined;
    const byCodeRow = atByCode.get(bid.bidCode);
    const row =
      byRecord ??
      (byCodeRow && firstLink(byCodeRow.fields[F.bids.package]) === pkgRecord ? byCodeRow : undefined) ??
      (jt ? atByPkgVendor.get(`${pkgRecord}:${jt}`) : undefined);

    if (row) {
      const fields: Fields = { ...owned };
      const current = selectName(row.fields[F.bids.status]);
      if (bid.status === "received" && canWriteReceived(current)) fields[F.bids.status] = "Received";
      updates.push({ bidId: bid.id, appCode: bid.bidCode, record: row, fields });
      continue;
    }

    // Create: needs the vendor in Airtable, found through its JobTread ID.
    const vendorRecord = jt ? links.vendorRecordByJobtread.get(jt) : undefined;
    if (!vendorRecord) {
      report.skipped.push({
        item: `Bid ${bid.bidCode} (${bid.vendorName})`,
        reason: !jt ? "vendor has no JobTread ID" : "vendor isn't in Airtable Vendors",
      });
      continue;
    }
    // Next free number from Airtable's rows for the package; also clear of the app's other bids.
    const atCodes = atCodesByPkgRecord.get(pkgRecord) ?? new Set<string>();
    let code = nextBidCode(pkg.packageCode, atCodes);
    while (appCodes.has(code) && code !== bid.bidCode) code = nextBidCode(pkg.packageCode, [...atCodes, code]);
    atCodes.add(code);
    atCodesByPkgRecord.set(pkgRecord, atCodes);
    appCodes.add(code);

    creates.push({
      bidId: bid.id,
      appCode: bid.bidCode,
      code,
      fields: {
        [F.bids.bidId]: code,
        [F.bids.package]: [pkgRecord],
        [F.bids.vendor]: [vendorRecord],
        ...(bid.contactName ? { [F.bids.contact]: bid.contactName } : {}),
        ...(bid.email ? { [F.bids.email]: bid.email } : {}),
        ...(bid.unsolicited ? { [F.bids.notes]: "Unsolicited" } : {}),
        ...owned,
        ...(bid.status === "received" ? { [F.bids.status]: "Received" } : {}),
      },
    });
  }

  if (updates.length) {
    await at.update(
      TABLES.bids,
      updates.map((u) => ({ id: u.record.id, fields: u.fields })),
    );
    for (const u of updates) {
      const atCode = str(u.record.fields[F.bids.bidId]);
      // Airtable's Bid ID wins; rename the app bid if the number is free in the app.
      let rename = atCode && atCode !== u.appCode ? atCode : null;
      if (rename && appCodes.has(rename)) {
        report.skipped.push({ item: `Bid ${u.appCode}`, reason: `Airtable calls it ${rename}, but that number is taken in Larkin Bids` });
        rename = null;
      }
      if (rename) {
        appCodes.delete(u.appCode);
        appCodes.add(rename);
      }
      await db
        .update(bids)
        .set({ airtableRecordId: u.record.id, ...(rename ? { bidCode: rename } : {}) })
        .where(eq(bids.id, u.bidId));
      if (rename) report.pushed.bidIdsChanged++;
    }
    report.pushed.updated += updates.length;
  }

  if (creates.length) {
    const created = await at.create(
      TABLES.bids,
      creates.map((c) => c.fields),
    );
    for (const [i, c] of creates.entries()) {
      const rec = created[i];
      await db
        .update(bids)
        .set({ airtableRecordId: rec.id, ...(c.code !== c.appCode ? { bidCode: c.code } : {}) })
        .where(eq(bids.id, c.bidId));
      if (c.code !== c.appCode) {
        report.pushed.bidIdsChanged++;
        report.skipped.push({ item: `Bid ${c.appCode}`, reason: `renumbered to ${c.code} to follow Airtable` });
      }
    }
    report.pushed.created += creates.length;
  }
}

// ---------------------------------------------------------------- triggers

/**
 * Queue a sync soon after a bid changes. Changes within the same minute
 * collapse into one run at the start of the next minute.
 */
export async function queueAirtableSync(db: Db, c: Config, reason: string, now = new Date()) {
  if (!airtableConfigured(c)) return null;
  const slot = Math.floor(now.getTime() / 60_000);
  return enqueue(
    db,
    "airtable.sync",
    { reason },
    { dedupeKey: `airtable.sync:soon:${slot}`, runAfter: new Date((slot + 1) * 60_000 + 5_000), priority: 50 },
  );
}
