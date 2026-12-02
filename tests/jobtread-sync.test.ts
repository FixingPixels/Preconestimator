import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { eq } from "drizzle-orm";
import { mapVendor, parseTrades, shortVendorName, syncJobTread, type PaveVendor } from "../src/server/integrations/jobtread-sync";
import { jobs, vendors } from "../src/server/db/schema";
import type { Db } from "../src/server/db/client";
import { freshDb, testConfig, TEST_DATABASE_URL } from "./helpers";

// Shape returned by JobTread for Mass Green (trimmed).
const massGreen: PaveVendor = {
  id: "22PhrFseFzz4",
  name: "Mass Green Insulation",
  archivedAt: null,
  customFieldValues: {
    nodes: [
      { customField: { name: "Email" }, value: "info@massgreeninsul.com" },
      { customField: { name: "Phone" }, value: "+13393310001" },
      { customField: { name: "Type" }, value: "Subcontractor" },
      { customField: { name: "Trade" }, value: "Insulation" },
      { customField: { name: "COI Expires" }, value: "2027-10-07" },
    ],
  },
  contacts: {
    nodes: [
      {
        name: "Bruno Xavier",
        customFieldValues: {
          nodes: [
            { customField: { name: "Email" }, value: "bruno@massgreeninsul.com" },
            { customField: { name: "Mobile" }, value: "+17816082214" },
          ],
        },
      },
    ],
  },
};

describe("JobTread vendor mapping", () => {
  it("maps custom fields and contacts", () => {
    expect(mapVendor(massGreen)).toEqual({
      jobtreadAccountId: "22PhrFseFzz4",
      name: "Mass Green Insulation",
      shortName: "Mass Green Insulation",
      type: "Subcontractor",
      trades: ["Insulation"],
      contactName: "Bruno Xavier",
      email: "bruno@massgreeninsul.com",
      phone: "+13393310001",
      emailDomains: ["massgreeninsul.com"],
      coiExpires: "2027-10-07",
      active: true,
    });
  });

  it("reads multi-select trades in either shape, and ignores personal mail domains", () => {
    expect(parseTrades(["Drywall", "Painting"])).toEqual(["Drywall", "Painting"]);
    expect(parseTrades("Drywall, Painting, Drywall")).toEqual(["Drywall", "Painting"]);
    expect(parseTrades(undefined)).toEqual([]);
    const gmail = mapVendor({
      ...massGreen,
      customFieldValues: { nodes: [{ customField: { name: "Email" }, value: "someone@gmail.com" }] },
      contacts: { nodes: [] },
    });
    expect(gmail.emailDomains).toEqual([]);
  });

  it("shortens company names for file names", () => {
    expect(shortVendorName("Gauthier Insulation, Inc.")).toBe("Gauthier Insulation");
    expect(shortVendorName("Atoro HVAC Inc")).toBe("Atoro HVAC");
    expect(shortVendorName("All In One & Moore Insulation")).toBe("All In One & Moore Insulation");
  });
});

describe.skipIf(!TEST_DATABASE_URL)("syncJobTread", () => {
  let db: Db;
  let close: () => Promise<void>;
  beforeEach(async () => ({ db, close } = await freshDb()));
  afterEach(async () => close());

  /** Fake Pave endpoint serving jobs over two pages and one vendor page. */
  function fakePave(vendorList: PaveVendor[]) {
    const jobPages: Record<string, { nodes: unknown[]; nextPage: string | null }> = {
      first: {
        nodes: [{ id: "J1", name: "46 Second Lane", number: "32", closedOn: null, location: { address: "46 Second Lane, Chelmsford, MA" } }],
        nextPage: "p2",
      },
      p2: { nodes: [{ id: "J2", name: "Old Job", number: "3", closedOn: "2026-01-01", location: null }], nextPage: null },
    };
    return (async (_url: string, init: RequestInit) => {
      const q = JSON.parse(String(init.body)).query.organization;
      if (q.jobs) return new Response(JSON.stringify({ organization: { jobs: jobPages[q.jobs.$.page ?? "first"] } }));
      return new Response(JSON.stringify({ organization: { accounts: { nodes: vendorList, nextPage: null } } }));
    }) as typeof fetch;
  }

  it("mirrors jobs across pages and vendors, keeping the app's job code", async () => {
    const c = testConfig({ JOBTREAD_GRANT_KEY: "k" });
    expect(await syncJobTread(db, c, fakePave([massGreen]))).toEqual({ jobs: 2, vendors: 1 });
    await db.update(jobs).set({ jobCode: "SECL" }).where(eq(jobs.jobtreadJobId, "J1"));

    await syncJobTread(db, c, fakePave([massGreen]));
    const all = await db.select().from(jobs).orderBy(jobs.name);
    expect(all.map((j) => [j.name, j.status, j.jobCode])).toEqual([
      ["46 Second Lane", "active", "SECL"],
      ["Old Job", "closed", null],
    ]);
    expect((await db.select().from(vendors))[0].trades).toEqual(["Insulation"]);
  });

  it("marks vendors gone from JobTread inactive instead of deleting them", async () => {
    const c = testConfig({ JOBTREAD_GRANT_KEY: "k" });
    const other = { ...massGreen, id: "V2", name: "Quality Insulation" };
    await syncJobTread(db, c, fakePave([massGreen, other]));
    await syncJobTread(db, c, fakePave([massGreen]));
    const rows = await db.select().from(vendors).orderBy(vendors.name);
    expect(rows.map((v) => [v.name, v.active])).toEqual([
      ["Mass Green Insulation", true],
      ["Quality Insulation", false],
    ]);
  });
});
