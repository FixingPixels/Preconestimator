import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { eq } from "drizzle-orm";
import { acceptUpload, applyExtraction, matchVendor, UploadError } from "../src/server/bids/intake";
import { bidExtractTask } from "../src/server/tasks/handlers/bids";
import { TaskRegistry } from "../src/server/tasks/registry";
import { runTick } from "../src/server/tasks/runner";
import { bidDocuments, bidLineItems, bids, jobs, packages, vendors } from "../src/server/db/schema";
import type { Db } from "../src/server/db/client";
import type { BidExtraction } from "../src/server/bids/extraction";
import { freshDb, testConfig, TEST_DATABASE_URL } from "./helpers";
import { massGreen, quality } from "./fixtures/extractions";

const pdf = (text: string) => Buffer.from(`%PDF-1.7\n${text}\n%%EOF`);

describe("matchVendor", () => {
  const candidates = [
    { id: 1, name: "Mass Green Insulation", shortName: "Mass Green Insulation", emailDomains: ["massgreeninsul.com"] },
    { id: 2, name: "Quality Insulation", shortName: "Quality Insulation", emailDomains: ["truteam.com"] },
    { id: 3, name: "Gauthier Insulation, Inc.", shortName: "Gauthier Insulation", emailDomains: [] },
  ];
  it("matches by sender domain, then by name ignoring company suffixes", () => {
    expect(matchVendor(candidates, massGreen)).toBe(1);
    expect(matchVendor(candidates, quality)).toBe(2);
    expect(matchVendor(candidates, { ...quality, vendor: { ...quality.vendor, name: "GAUTHIER INSULATION INC." } })).toBe(3);
  });
  it("returns null rather than guessing", () => {
    expect(matchVendor(candidates, { ...quality, vendor: { ...quality.vendor, name: "Insulation" } })).toBeNull();
    expect(matchVendor(candidates, { ...quality, vendor: { ...quality.vendor, name: "Northeast Foam" } })).toBeNull();
  });
});

describe.skipIf(!TEST_DATABASE_URL)("bid intake", () => {
  let db: Db;
  let close: () => Promise<void>;
  let packageId: number;
  let massGreenId: number;

  beforeEach(async () => {
    ({ db, close } = await freshDb());
    const [job] = await db.insert(jobs).values({ name: "46 Second Lane", jobCode: "SECL", address: "46 Second Lane, Chelmsford" }).returning();
    const [pkg] = await db
      .insert(packages)
      .values({ jobId: job.id, packageCode: "SECL-07", trade: "Insulation", csiDivision: "07", budgetCost: "6500.00" })
      .returning();
    packageId = pkg.id;
    const vs = await db
      .insert(vendors)
      .values([
        { jobtreadAccountId: "22PhrFseFzz4", name: "Mass Green Insulation", shortName: "Mass Green Insulation", trades: ["Insulation"], emailDomains: ["massgreeninsul.com"] },
        { jobtreadAccountId: "22Pj2ig7T9br", name: "Quality Insulation", shortName: "Quality Insulation", trades: ["Insulation"], emailDomains: ["truteam.com"] },
      ])
      .returning();
    massGreenId = vs[0].id;
  });
  afterEach(async () => close());

  it("refuses files that aren't PDFs and recognises the same file uploaded twice", async () => {
    await expect(acceptUpload(db, { packageId, fileName: "x.docx", data: Buffer.from("PK\u0003\u0004") })).rejects.toThrow(UploadError);
    const first = await acceptUpload(db, { packageId, fileName: "a.pdf", data: pdf("one") });
    const again = await acceptUpload(db, { packageId, fileName: "a-copy.pdf", data: pdf("one") });
    expect(again).toEqual({ documentId: first.documentId, duplicate: true });
  });

  it("reads uploads in the background, creates bids, and drops the file", async () => {
    const byFile: Record<string, BidExtraction> = { "mg.pdf": massGreen, "q.pdf": quality };
    const contexts: string[] = [];
    const registry = new TaskRegistry().register(
      bidExtractTask(() => async ({ fileName, context }) => {
        contexts.push(context);
        return byFile[fileName];
      }),
    );
    await acceptUpload(db, { packageId, fileName: "mg.pdf", data: pdf("mg") });
    await acceptUpload(db, { packageId, fileName: "q.pdf", data: pdf("q") });

    const result = await runTick({ db, config: testConfig(), registry, schedules: [], budgetMs: 10_000, leaseSeconds: 300, minRemainingMs: 0 });
    expect(result).toEqual({ enqueued: 0, ran: 2, failed: 0 });
    expect(contexts[0]).toContain("Vendors on file for this trade: Mass Green Insulation, Quality Insulation");

    const rows = await db.select().from(bids).orderBy(bids.bidCode);
    expect(rows.map((b) => [b.bidCode, b.vendorName, b.bidAmount, b.status, b.unsolicited])).toEqual([
      ["SECL-07-01", "Mass Green Insulation", "12794.34", "received", true],
      ["SECL-07-02", "Quality Insulation", "9291.00", "received", true],
    ]);
    const docs = await db.select().from(bidDocuments).orderBy(bidDocuments.id);
    expect(docs.every((d) => d.fileData === null)).toBe(true);
    expect(docs.map((d) => d.extractionStatus)).toEqual(["needs_review", "needs_review"]);
    expect(docs[0].quoteDate).toBe("2026-11-12");
    expect(docs[1].quoteDate).toBeNull();

    const qLines = await db.select().from(bidLineItems).where(eq(bidLineItems.bidDocumentId, docs[1].id));
    expect(qLines.find((l) => l.kind === "addon")).toMatchObject({ variant: "R21 Basement Exterior Walls", extendedPrice: "447.00", spec: "R-21" });
  });

  it("is safe to apply twice, and a new document from the same vendor supersedes the old one", async () => {
    const a = await acceptUpload(db, { packageId, fileName: "mg.pdf", data: pdf("mg-v1"), vendorId: massGreenId });
    await applyExtraction(db, a.documentId, massGreen);
    await applyExtraction(db, a.documentId, massGreen);
    expect(await db.select().from(bids)).toHaveLength(1);
    expect(await db.select().from(bidLineItems)).toHaveLength(massGreen.lines.length);

    const b = await acceptUpload(db, { packageId, fileName: "mg-rev.pdf", data: pdf("mg-v2") });
    await applyExtraction(db, b.documentId, { ...massGreen, totals: { ...massGreen.totals, baseTotal: 11900 } });
    const [bid] = await db.select().from(bids);
    expect(bid.bidAmount).toBe("11900.00");
    const [old] = await db.select().from(bidDocuments).where(eq(bidDocuments.id, a.documentId));
    expect(old.supersededBy).toBe(b.documentId);
  });

  it("records an unknown vendor by the name on the bid", async () => {
    const d = await acceptUpload(db, { packageId, fileName: "x.pdf", data: pdf("x") });
    const r = await applyExtraction(db, d.documentId, { ...quality, vendor: { ...quality.vendor, name: "Northeast Foam LLC" } });
    expect(r.vendorId).toBeNull();
    expect(r.warnings[0]).toMatch(/isn't a vendor in JobTread/);
    expect((await db.select().from(bids))[0].vendorName).toBe("Northeast Foam LLC");
  });

  it("shows a failed read on the document and keeps the file for a retry", async () => {
    const registry = new TaskRegistry().register(
      bidExtractTask(() => async () => {
        throw new Error("overloaded");
      }),
    );
    const d = await acceptUpload(db, { packageId, fileName: "mg.pdf", data: pdf("mg") });
    await runTick({ db, config: testConfig(), registry, schedules: [], budgetMs: 10_000, leaseSeconds: 300, minRemainingMs: 0 });
    const [doc] = await db.select().from(bidDocuments).where(eq(bidDocuments.id, d.documentId));
    expect(doc.extractionStatus).toBe("failed");
    expect(doc.error).toMatch(/overloaded/);
    expect(doc.fileData).not.toBeNull();
  });
});
