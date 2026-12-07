import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { eq } from "drizzle-orm";
import {
  BID_STATUS_FROM_AIRTABLE,
  BID_STATUS_TO_AIRTABLE,
  canWriteReceived,
  lastAirtableReport,
  nextBidCode,
  PACKAGE_STATUS_FROM_AIRTABLE,
  pulledStatus,
  syncAirtable,
} from "../src/server/integrations/airtable-sync";
import { airtableClient, F, TABLES } from "../src/server/integrations/airtable";
import { acceptUpload, applyExtraction } from "../src/server/bids/intake";
import { bids, jobs, packageBudgetLines, budgetLines, packages, vendors } from "../src/server/db/schema";
import type { Db } from "../src/server/db/client";
import { freshDb, testConfig, TEST_DATABASE_URL } from "./helpers";
import { massGreen, quality } from "./fixtures/extractions";
import { AT, COMPUTED_BID_FIELDS, fakeAirtable } from "./fixtures/fake-airtable";

const config = testConfig({ AIRTABLE_TOKEN: "pat-test", AIRTABLE_BASE_ID: "appSpFLFeRXfi2fEP" });
const noWait = async () => undefined;

describe("status rules", () => {
  it("maps every app status to Airtable and back", () => {
    for (const [app, at] of Object.entries(BID_STATUS_TO_AIRTABLE)) expect(BID_STATUS_FROM_AIRTABLE[at]).toBe(app);
    expect(PACKAGE_STATUS_FROM_AIRTABLE["Out to Bid"]).toBe("out_to_bid");
  });

  it("writes Received only over earlier statuses or a blank one", () => {
    for (const s of [null, "", "To Invite", "Drafted", "Sent", "Followed Up"]) expect(canWriteReceived(s)).toBe(true);
    for (const s of ["Received", "Declined", "No Response", "Awarded", "Not Awarded"]) expect(canWriteReceived(s)).toBe(false);
  });

  it("never pulls a status backwards", () => {
    expect(pulledStatus("received", "sent")).toBe("received");
    expect(pulledStatus("sent", "received")).toBe("received");
    expect(pulledStatus("received", "declined")).toBe("declined");
    expect(pulledStatus("awarded", "not_awarded")).toBe("not_awarded"); // people decide awards in Airtable
    expect(pulledStatus("drafted", undefined)).toBe("drafted");
  });

  it("numbers after the highest Bid ID in the package", () => {
    expect(nextBidCode("OAK-07B", [])).toBe("OAK-07B-01");
    expect(nextBidCode("OAK-07B", ["OAK-07B-01", "OAK-07B-03", "OAK-07-09", "OAK-07B-x"])).toBe("OAK-07B-04");
  });
});

describe("Airtable client", () => {
  it("waits 30 seconds and retries on 429", async () => {
    const fake = fakeAirtable({ jobs: [AT.job] }, { rateLimitFirst: 1 });
    const waits: number[] = [];
    const client = airtableClient(config, { fetch: fake.fetchImpl, sleep: async (ms) => void waits.push(ms) });
    expect(await client.listAll(TABLES.jobs, [F.jobs.code])).toHaveLength(1);
    expect(waits).toContain(30_000);
  });

  it("refuses to write computed fields or read-only tables, and has no delete", async () => {
    const client = airtableClient(config, { fetch: fakeAirtable({}).fetchImpl, sleep: noWait });
    await expect(client.update(TABLES.bids, [{ id: "rec1", fields: { [COMPUTED_BID_FIELDS[0]]: "x" } }])).rejects.toThrow(/read-only/);
    await expect(client.create(TABLES.packages, [{ [F.packages.status]: "Leveling" }])).rejects.toThrow(/never writes/);
    expect("delete" in client).toBe(false);
  });
});

describe.skipIf(!TEST_DATABASE_URL)("syncAirtable", () => {
  let db: Db;
  let close: () => Promise<void>;
  let jobId: number;
  let insulationId: number;
  const pdf = (s: string) => Buffer.from(`%PDF-1.7 ${s}`);

  beforeEach(async () => {
    ({ db, close } = await freshDb());
    const [job] = await db.insert(jobs).values({ jobtreadJobId: "22Pfc8kNyuHu", name: "40 Oak St", jobCode: "OAK" }).returning();
    jobId = job.id;
    const [pkg] = await db
      .insert(packages)
      .values({ jobId, packageCode: "OAK-07B", trade: "Insulation", csiDivision: "07" })
      .returning();
    insulationId = pkg.id;
    await db.insert(vendors).values([
      { jobtreadAccountId: "22PhrFseFzz4", name: "Mass Green Insulation", trades: ["Insulation"], emailDomains: ["massgreeninsul.com"] },
      { jobtreadAccountId: "22Pj2ig7T9br", name: "Quality Insulation", trades: ["Insulation"], emailDomains: ["truteam.com"] },
    ]);
  });
  afterEach(async () => close());

  /** The two 40 Oak insulation bids, read and recorded as unsolicited (OAK-07B-01 Mass Green, -02 Quality). */
  async function twoReceivedBids() {
    const a = await acceptUpload(db, { packageId: insulationId, fileName: "mg.pdf", data: pdf("mg") });
    await applyExtraction(db, a.documentId, massGreen);
    const b = await acceptUpload(db, { packageId: insulationId, fileName: "q.pdf", data: pdf("q") });
    await applyExtraction(db, b.documentId, quality);
  }

  const run = (fake: ReturnType<typeof fakeAirtable>) => syncAirtable(db, config, { fetch: fake.fetchImpl, sleep: noWait });

  function assertSafe(fake: ReturnType<typeof fakeAirtable>) {
    expect(fake.requests.some((r) => r.method === "DELETE")).toBe(false);
    const written = fake.writtenFields();
    expect(written.filter((f) => COMPUTED_BID_FIELDS.includes(f))).toEqual([]);
    expect(written.filter((f) => !fake.writable.has(f))).toEqual([]);
    expect(fake.requests.filter((r) => r.method !== "GET").every((r) => r.table === TABLES.bids)).toBe(true);
  }

  it("first run on 40 Oak: links OAK-07B, pulls OAK-31, and adds both received bids to Airtable", async () => {
    await twoReceivedBids();
    const fake = fakeAirtable({
      jobs: [AT.job],
      packages: [AT.insulation, AT.excavation],
      vendors: [AT.massGreen, AT.quality, AT.gauthier],
      bids: [],
    });
    const report = await run(fake);

    expect(report.pulled).toMatchObject({ packagesCreated: 1, packagesUpdated: 1 });
    expect(report.pushed).toEqual({ created: 2, updated: 0, bidIdsChanged: 0 });
    const rows = fake.rows("bids").map((r) => r.fields);
    expect(rows).toEqual([
      expect.objectContaining({
        [F.bids.bidId]: "OAK-07B-01",
        [F.bids.package]: [AT.insulation.id],
        [F.bids.vendor]: [AT.massGreen.id],
        [F.bids.status]: "Received",
        [F.bids.bidAmount]: 12794.34,
        [F.bids.quoteNumber]: "3047589",
        [F.bids.quoteDate]: "2026-11-12",
        [F.bids.validUntil]: "2026-12-12",
        [F.bids.notes]: "Unsolicited",
      }),
      expect.objectContaining({ [F.bids.bidId]: "OAK-07B-02", [F.bids.vendor]: [AT.quality.id], [F.bids.bidAmount]: 9291 }),
    ]);
    expect(rows[1][F.bids.quoteDate]).toBeUndefined(); // Quality left its date blank: nothing written

    const pkgs = await db.select().from(packages).orderBy(packages.packageCode);
    expect(pkgs.map((p) => [p.packageCode, p.trade, p.airtableRecordId, p.dueDate])).toEqual([
      ["OAK-07B", "Insulation", AT.insulation.id, "2026-11-10"],
      ["OAK-31", "Excavation", AT.excavation.id, "2026-11-10"],
    ]);
    const appBids = await db.select().from(bids).orderBy(bids.bidCode);
    expect(appBids.every((b) => b.airtableRecordId?.startsWith("recNEW"))).toBe(true);
    assertSafe(fake);

    // Second run: nothing changed, nothing written.
    const before = fake.requests.length;
    const again = await run(fake);
    expect(again.pushed).toEqual({ created: 0, updated: 0, bidIdsChanged: 0 });
    expect(fake.requests.slice(before).every((r) => r.method === "GET")).toBe(true);
    expect((await lastAirtableReport(db))?.ok).toBe(true);
  });

  it("puts a bid on the invited vendor's row, and renumbers an unlinked app bid that clashes", async () => {
    await twoReceivedBids(); // app: OAK-07B-01 Mass Green, OAK-07B-02 Quality (both unlinked)
    // Airtable invited Quality as OAK-07B-01 and Gauthier as OAK-07B-02.
    const fake = fakeAirtable({
      jobs: [AT.job],
      packages: [AT.insulation],
      vendors: [AT.massGreen, AT.quality, AT.gauthier],
      bids: [
        {
          id: "recQUALITYINVITE",
          fields: {
            [F.bids.bidId]: "OAK-07B-01",
            [F.bids.package]: [AT.insulation.id],
            [F.bids.vendor]: [AT.quality.id],
            [F.bids.status]: "Sent",
            [F.bids.sentDate]: "2026-11-20",
            [F.bids.followupsSent]: 1,
            [F.bids.gmailThreadId]: "thread-q",
            [F.bids.contact]: "Tom Lee",
          },
        },
        {
          id: "recGAUTHIERINVIT",
          fields: {
            [F.bids.bidId]: "OAK-07B-02",
            [F.bids.package]: [AT.insulation.id],
            [F.bids.vendor]: [AT.gauthier.id],
            [F.bids.status]: "Sent",
            [F.bids.vendorName]: ["Gauthier Insulation, Inc."],
          },
        },
      ],
    });
    const report = await run(fake);

    const byCode = Object.fromEntries((await db.select().from(bids)).map((b) => [b.bidCode, b]));
    // Quality's received bid now carries Airtable's ID and invitation details.
    expect(byCode["OAK-07B-01"]).toMatchObject({
      vendorName: "Quality Insulation",
      airtableRecordId: "recQUALITYINVITE",
      status: "received",
      gmailThreadId: "thread-q",
      followupsSent: 1,
      sentDate: "2026-11-20",
    });
    // Gauthier's invitation is pulled in (not received: nothing pushed for it).
    expect(byCode["OAK-07B-02"]).toMatchObject({ vendorName: "Gauthier Insulation, Inc.", status: "sent", airtableRecordId: "recGAUTHIERINVIT" });
    // Mass Green was unlinked and clashed: renumbered after Airtable's highest, then created there.
    expect(byCode["OAK-07B-03"]).toMatchObject({ vendorName: "Mass Green Insulation" });
    expect(report.skipped.some((s) => /renumbered to OAK-07B-03/.test(s.reason))).toBe(true);

    const rows = Object.fromEntries(fake.rows("bids").map((r) => [r.fields[F.bids.bidId], r.fields]));
    expect(rows["OAK-07B-01"]).toMatchObject({ [F.bids.status]: "Received", [F.bids.bidAmount]: 9291 });
    expect(rows["OAK-07B-01"][F.bids.notes]).toBeUndefined(); // invited, not unsolicited: Notes untouched
    expect(rows["OAK-07B-02"][F.bids.status]).toBe("Sent"); // Gauthier untouched
    expect(rows["OAK-07B-03"]).toMatchObject({ [F.bids.vendor]: [AT.massGreen.id], [F.bids.status]: "Received" });
    assertSafe(fake);
  });

  it("never moves Airtable's status backwards", async () => {
    await twoReceivedBids();
    const decided = (id: string, code: string, vendor: string, status: string) => ({
      id,
      fields: { [F.bids.bidId]: code, [F.bids.package]: [AT.insulation.id], [F.bids.vendor]: [vendor], [F.bids.status]: status },
    });
    const fake = fakeAirtable({
      jobs: [AT.job],
      packages: [AT.insulation],
      vendors: [AT.massGreen, AT.quality],
      bids: [
        decided("recMGAWARDEDXXXX", "OAK-07B-01", AT.massGreen.id, "Awarded"),
        decided("recQDECLINEDXXXX", "OAK-07B-02", AT.quality.id, "Declined"),
      ],
    });
    await run(fake);
    const rows = fake.rows("bids");
    expect(rows.map((r) => r.fields[F.bids.status])).toEqual(["Awarded", "Declined"]);
    expect(rows[0].fields[F.bids.bidAmount]).toBe(12794.34); // the app's own fields still land
    const patches = fake.requests.filter((r) => r.method === "PATCH").flatMap((r) => r.body.records);
    expect(patches.every((p: any) => !(F.bids.status in p.fields))).toBe(true);
    // The app follows Airtable's decisions.
    const appStatuses = (await db.select().from(bids).orderBy(bids.bidCode)).map((b) => b.status);
    expect(appStatuses).toEqual(["awarded", "declined"]);
  });

  it("skips a bid whose vendor has no JobTread ID, and reports it", async () => {
    const d = await acceptUpload(db, { packageId: insulationId, fileName: "nf.pdf", data: pdf("nf") });
    await applyExtraction(db, d.documentId, { ...quality, vendor: { ...quality.vendor, name: "Northeast Foam LLC", email: null } });
    const fake = fakeAirtable({ jobs: [AT.job], packages: [AT.insulation], vendors: [AT.quality], bids: [] });
    const report = await run(fake);
    expect(fake.rows("bids")).toHaveLength(0);
    expect(report.skipped).toContainEqual({ item: "Bid OAK-07B-01 (Northeast Foam LLC)", reason: "vendor has no JobTread ID" });
  });

  it("reports jobs and packages it can't match, and never creates app jobs", async () => {
    await db.insert(packages).values({ jobId, packageCode: "OAK-99", trade: "Other" });
    const fake = fakeAirtable({
      jobs: [AT.job, { id: "recOTHERJOBXXXXX", fields: { [F.jobs.name]: "Elsewhere", [F.jobs.code]: "ZZZ" } }],
      packages: [AT.insulation],
      vendors: [],
      bids: [],
    });
    const report = await run(fake);
    expect(report.skipped).toContainEqual({ item: "Airtable job Elsewhere (ZZZ)", reason: "no job in Larkin Bids has this job code" });
    expect(report.notInAirtable).toEqual(["OAK-99"]);
    expect(await db.select().from(jobs)).toHaveLength(1);
  });

  it("keeps a JobTread-linked budget over Airtable's, but takes Airtable's when nothing is linked", async () => {
    const [line] = await db
      .insert(budgetLines)
      .values({ jobId, lineName: "07 22 00 Thermal Insulation", budgetCost: "338147.00", jobtreadCostItemId: "22PgLKAVsReN" })
      .returning();
    await db.insert(packageBudgetLines).values({ packageId: insulationId, budgetLineId: line.id });
    await db.update(packages).set({ budgetCost: "338147.00" }).where(eq(packages.id, insulationId));
    const withBudget = (rec: typeof AT.insulation, budget: number) => ({ ...rec, fields: { ...rec.fields, [F.packages.budgetCost]: budget } });
    const fake = fakeAirtable({
      jobs: [AT.job],
      packages: [withBudget(AT.insulation, 300000), withBudget(AT.excavation, 850000)],
      vendors: [],
      bids: [],
    });
    const report = await run(fake);
    const pkgs = Object.fromEntries((await db.select().from(packages)).map((p) => [p.packageCode, p.budgetCost]));
    expect(pkgs).toEqual({ "OAK-07B": "338147.00", "OAK-31": "850000.00" });
    expect(report.skipped.some((s) => s.item === "Package OAK-07B budget")).toBe(true);
  });
});
