import crypto from "node:crypto";
import { and, eq, ne, sql } from "drizzle-orm";
import type { Db } from "../db/client";
import { activityLog, bidDocuments, bidLineItems, bids, jobs, packages, vendors } from "../db/schema";
import { enqueue } from "../tasks/queue";
import { emailDomain } from "../integrations/jobtread-sync";
import { reviewExtraction, type BidExtraction } from "./extraction";

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

export class UploadError extends Error {}

/**
 * Accept a bid file for a package and queue it for extraction. The same file
 * uploaded twice to one package is recognised by its hash and not re-read.
 */
export async function acceptUpload(
  db: Db,
  input: { packageId: number; fileName: string; data: Buffer; vendorId?: number | null; userId?: number | null },
): Promise<{ documentId: number; duplicate: boolean }> {
  if (input.data.length === 0) throw new UploadError("The file is empty.");
  if (input.data.length > MAX_UPLOAD_BYTES) throw new UploadError("The file is larger than 25 MB.");
  if (input.data.subarray(0, 5).toString("latin1") !== "%PDF-") throw new UploadError("Only PDF files can be read.");

  const [pkg] = await db.select({ id: packages.id }).from(packages).where(eq(packages.id, input.packageId));
  if (!pkg) throw new UploadError("Package not found.");

  const sha256 = crypto.createHash("sha256").update(input.data).digest("hex");
  const inserted = await db
    .insert(bidDocuments)
    .values({
      packageId: input.packageId,
      vendorId: input.vendorId ?? null,
      source: "upload",
      fileName: input.fileName,
      sizeBytes: input.data.length,
      sha256,
      fileData: input.data,
      uploadedBy: input.userId ?? null,
    })
    .onConflictDoNothing({ target: [bidDocuments.packageId, bidDocuments.sha256] })
    .returning({ id: bidDocuments.id });

  if (inserted.length === 0) {
    const [existing] = await db
      .select({ id: bidDocuments.id })
      .from(bidDocuments)
      .where(and(eq(bidDocuments.packageId, input.packageId), eq(bidDocuments.sha256, sha256)));
    return { documentId: existing.id, duplicate: true };
  }

  const documentId = inserted[0].id;
  await enqueue(db, "bid.extract", { documentId }, { dedupeKey: `bid.extract:${documentId}`, priority: 20 });
  await db.insert(activityLog).values({
    userId: input.userId ?? null,
    entityType: "bid_document",
    entityId: String(documentId),
    action: "uploaded",
    detail: { fileName: input.fileName, sizeBytes: input.data.length },
  });
  return { documentId, duplicate: false };
}

type VendorCandidate = Pick<typeof vendors.$inferSelect, "id" | "name" | "shortName" | "emailDomains">;

const normalise = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\b(inc|llc|corp|corporation|co|company|ltd|the)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Find the JobTread vendor that sent a bid: sender domain first, then name. */
export function matchVendor(candidates: VendorCandidate[], x: BidExtraction): number | null {
  const domain = emailDomain(x.vendor.email);
  if (domain) {
    const byDomain = candidates.find((v) => v.emailDomains.includes(domain));
    if (byDomain) return byDomain.id;
  }
  const name = normalise(x.vendor.name);
  if (!name) return null;
  const names = (v: VendorCandidate) => [normalise(v.name), normalise(v.shortName ?? "")].filter(Boolean);
  const exact = candidates.find((v) => names(v).includes(name));
  if (exact) return exact.id;
  const partial = candidates.filter((v) =>
    names(v).some((n) => n.length >= 5 && name.length >= 5 && (n.includes(name) || name.includes(n))),
  );
  return partial.length === 1 ? partial[0].id : null;
}

const isoDate = (s: string | null) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null);
const money = (n: number | null | undefined) => (n === null || n === undefined ? null : n.toFixed(2));

/** Context sent with the PDF, so vendor names come back in Larkin's terms. */
export async function extractionContext(db: Db, packageId: number): Promise<string> {
  const [row] = await db
    .select({ pkg: packages, job: jobs })
    .from(packages)
    .innerJoin(jobs, eq(jobs.id, packages.jobId))
    .where(eq(packages.id, packageId));
  const known = await tradeVendors(db, row.pkg.trade);
  return [
    `Job: ${row.job.name}${row.job.address ? ` (${row.job.address})` : ""}.`,
    `Bid package: ${row.pkg.trade} (${row.pkg.packageCode}).`,
    known.length ? `Vendors on file for this trade: ${known.map((v) => v.name).join(", ")}.` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

async function tradeVendors(db: Pick<Db, "select">, trade: string) {
  return db
    .select({ id: vendors.id, name: vendors.name, shortName: vendors.shortName, emailDomains: vendors.emailDomains })
    .from(vendors)
    .where(and(eq(vendors.active, true), sql`${trade} = ANY(${vendors.trades})`));
}

/**
 * Record an extraction: link or create the vendor's bid in the package, replace
 * this document's lines, mark earlier documents from the vendor superseded, and
 * drop the uploaded bytes. Safe to run again for the same document.
 */
export async function applyExtraction(db: Db, documentId: number, x: BidExtraction) {
  return db.transaction(async (tx) => {
    const [doc] = await tx.select().from(bidDocuments).where(eq(bidDocuments.id, documentId));
    if (!doc) throw new Error(`Bid document ${documentId} not found`);
    const [pkg] = await tx.select().from(packages).where(eq(packages.id, doc.packageId));

    const { computedTotal, warnings } = reviewExtraction(x);

    // Vendor: chosen at upload, else matched (trade vendors first, then any active vendor).
    let vendorId = doc.vendorId;
    if (!vendorId) {
      vendorId = matchVendor(await tradeVendors(tx, pkg.trade), x);
      if (!vendorId) {
        const all = await tx
          .select({ id: vendors.id, name: vendors.name, shortName: vendors.shortName, emailDomains: vendors.emailDomains })
          .from(vendors)
          .where(eq(vendors.active, true));
        vendorId = matchVendor(all, x);
      }
    }
    const [vendor] = vendorId ? await tx.select().from(vendors).where(eq(vendors.id, vendorId)) : [];
    if (!vendor) warnings.unshift(`"${x.vendor.name}" isn't a vendor in JobTread yet.`);
    const vendorName = vendor?.name ?? x.vendor.name;

    const amount = x.totals.baseTotal ?? x.totals.grandTotal ?? computedTotal;
    const today = new Date().toISOString().slice(0, 10);
    const summary = [
      x.inclusions.length ? `Includes: ${x.inclusions.join("; ")}` : "",
      x.exclusions.length ? `Excludes: ${x.exclusions.join("; ")}` : "",
    ]
      .filter(Boolean)
      .join(" | ");

    // One bid per vendor per package; a new document from the same vendor is a revision.
    const [existing] = await tx
      .select()
      .from(bids)
      .where(
        and(
          eq(bids.packageId, pkg.id),
          vendor ? eq(bids.vendorId, vendor.id) : sql`${bids.vendorId} IS NULL AND ${bids.vendorName} = ${vendorName}`,
        ),
      );

    let bidId: number;
    const bidFields = {
      status: "received" as const,
      bidAmount: money(amount),
      inclusionsExclusions: summary || null,
      contactName: x.vendor.salesperson ?? vendor?.contactName ?? null,
      email: x.vendor.email ?? vendor?.email ?? null,
      updatedAt: new Date(),
    };
    if (existing) {
      bidId = existing.id;
      await tx
        .update(bids)
        .set({ ...bidFields, receivedDate: existing.receivedDate ?? today })
        .where(eq(bids.id, existing.id));
    } else {
      // Next number after the highest in use (not the count: a deleted bid would make the count reuse a live number).
      const [{ n }] = await tx
        .select({ n: sql<number>`coalesce(max(substring(${bids.bidCode} from '-(\\d+)$')::int), 0)` })
        .from(bids)
        .where(eq(bids.packageId, pkg.id));
      const [created] = await tx
        .insert(bids)
        .values({
          ...bidFields,
          bidCode: `${pkg.packageCode}-${String(n + 1).padStart(2, "0")}`,
          packageId: pkg.id,
          vendorId: vendor?.id ?? null,
          vendorName,
          receivedDate: today,
          // Uploaded without an invitation from the app.
          unsolicited: true,
        })
        .returning({ id: bids.id });
      bidId = created.id;
    }

    await tx.delete(bidLineItems).where(eq(bidLineItems.bidDocumentId, doc.id));
    if (x.lines.length) {
      await tx.insert(bidLineItems).values(
        x.lines.map((l, i) => ({
          bidDocumentId: doc.id,
          variant: l.variant || "Base",
          kind: l.kind,
          section: l.section,
          label: l.area,
          description: [l.description, l.material && !l.description.includes(l.material) ? `(${l.material})` : ""]
            .filter(Boolean)
            .join(" "),
          spec: l.spec,
          thickness: l.thickness,
          quantity: l.quantity === null ? null : String(l.quantity),
          unit: l.unit,
          unitPrice: money(l.unitPrice),
          extendedPrice: money(l.extendedPrice),
          sortOrder: i,
        })),
      );
    }

    await tx
      .update(bidDocuments)
      .set({
        bidId,
        quoteNumber: x.quote.number,
        quoteDate: isoDate(x.quote.date),
        validUntil: isoDate(x.quote.validUntil),
        statedTotal: money(x.totals.grandTotal ?? x.totals.baseTotal),
        computedTotal: money(computedTotal),
        extraction: x,
        warnings,
        extractionStatus: warnings.length ? "needs_review" : "extracted",
        extractedAt: new Date(),
        error: null,
        fileData: null,
      })
      .where(eq(bidDocuments.id, doc.id));

    await tx
      .update(bidDocuments)
      .set({ supersededBy: doc.id })
      .where(and(eq(bidDocuments.bidId, bidId), ne(bidDocuments.id, doc.id), sql`${bidDocuments.supersededBy} IS NULL`));

    await tx.insert(activityLog).values({
      entityType: "bid",
      entityId: String(bidId),
      action: "extracted",
      detail: { documentId: doc.id, lines: x.lines.length, amount, warnings: warnings.length },
    });

    return { bidId, vendorId: vendor?.id ?? null, lines: x.lines.length, warnings };
  });
}

export class DeleteError extends Error {}

/**
 * Remove a bid from the app: its documents and lines go with it. Only app data
 * is deleted; the vendor's PDF in Drive and JobTread records are untouched.
 */
export async function deleteBid(db: Db, bidId: number, userId: number | null) {
  return db.transaction(async (tx) => {
    const [bid] = await tx.select().from(bids).where(eq(bids.id, bidId));
    if (!bid) throw new DeleteError("Bid not found.");
    const docs = await tx.select({ id: bidDocuments.id, status: bidDocuments.extractionStatus, fileName: bidDocuments.fileName }).from(bidDocuments).where(eq(bidDocuments.bidId, bidId));
    if (docs.some((d) => d.status === "extracting")) throw new DeleteError("A revision of this bid is being read right now. Try again in a minute.");

    // Lines cascade from their documents; documents would otherwise survive as orphans (bid_id set null).
    await tx.delete(bidDocuments).where(eq(bidDocuments.bidId, bidId));
    await tx.delete(bids).where(eq(bids.id, bidId));
    await tx.insert(activityLog).values({
      userId,
      entityType: "bid",
      entityId: String(bidId),
      action: "deleted",
      detail: {
        bidCode: bid.bidCode,
        packageId: bid.packageId,
        vendorName: bid.vendorName,
        bidAmount: bid.bidAmount,
        files: docs.map((d) => d.fileName),
      },
    });
    return { bidCode: bid.bidCode };
  });
}

/** Remove an upload that never became a bid (waiting or failed). */
export async function deleteUpload(db: Db, documentId: number, userId: number | null) {
  const [doc] = await db.select().from(bidDocuments).where(eq(bidDocuments.id, documentId));
  if (!doc) throw new DeleteError("Upload not found.");
  if (doc.bidId) throw new DeleteError("This file is part of a bid; delete the bid instead.");
  if (doc.extractionStatus === "extracting") throw new DeleteError("Claude is reading this file right now. Try again in a minute.");
  await db.delete(bidDocuments).where(eq(bidDocuments.id, documentId));
  await db.insert(activityLog).values({
    userId,
    entityType: "bid_document",
    entityId: String(documentId),
    action: "deleted",
    detail: { fileName: doc.fileName, packageId: doc.packageId, status: doc.extractionStatus },
  });
  return { fileName: doc.fileName };
}
