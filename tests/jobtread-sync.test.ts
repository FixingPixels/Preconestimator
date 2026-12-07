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

  it("keeps every selected trade, including names that contain commas", () => {
    // BPI Construction as JobTread returns it: one "Trade" value per selected option.
    const bpi: PaveVendor = {
      id: "22PfcFe67PZE",
      name: "BPI Construction",
      archivedAt: null,
      customFieldValues: {
        nodes: [
          { customField: { name: "Email" }, value: "inbox@bpiconstruction.com" },
          { customField: { name: "Type" }, value: "Subcontractor" },
          { customField: { name: "Trade" }, value: "Framing, Siding, Walls" },
          { customField: { name: "Trade" }, value: "Roofing - Asphalt" },
          { customField: { name: "Trade" }, value: "Roofing - Metal" },
          { customField: { name: "Trade" }, value: "Siding" },
          { customField: { name: "COI Expires" }, value: "2027-03-14" },
        ],
      },
      contacts: { nodes: [] },
    };
    expect(mapVendor(bpi).trades).toEqual(["Framing, Siding, Walls", "Roofing - Asphalt", "Roofing - Metal", "Siding"]);
    expect(parseTrades([["Drywall", "Painting"], "Drywall", null])).toEqual(["Drywall", "Painting"]);
  });

  it("ignores personal mail domains", () => {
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

  /**
   * JobTread's worst-case size: a connection's page size times (1 + what each
   * node nests). The live API accepted 520 and refused 1,040 (413 Request
   * Entity Too Large); the fake refuses anything above what was seen to pass.
   */
  function worstCase(node: unknown): number {
    if (!node || typeof node !== "object") return 0;
    const { $: args, ...children } = node as Record<string, unknown>;
    const nested = Object.values(children).reduce<number>((sum, child) => sum + worstCase(child), 0);
    const size = (args as { size?: number } | undefined)?.size;
    return size ? size * (1 + nested) : nested;
  }

  /** Fake Pave endpoint serving jobs over two pages and vendors one at a time, enforcing JobTread's size limit. */
  function fakePave(vendorList: PaveVendor[]) {
    const jobPages: Record<string, { nodes: unknown[]; nextPage: string | null }> = {
      first: {
        nodes: [{ id: "J1", name: "46 Second Lane", number: "32", closedOn: null, location: { address: "46 Second Lane, Chelmsford, MA", city: "Chelmsford" } }],
        nextPage: "p2",
      },
      p2: { nodes: [{ id: "J2", name: "Old Job", number: "3", closedOn: "2026-01-01", location: null }], nextPage: null },
    };
    return (async (_url: string, init: RequestInit) => {
      const q = JSON.parse(String(init.body)).query.organization;
      if (worstCase(q) > 520) return new Response("Request Entity Too Large", { status: 413 });
      if (q.jobs) return new Response(JSON.stringify({ organization: { jobs: jobPages[q.jobs.$.page ?? "first"] } }));
      // One vendor per page, to exercise paging.
      const i = q.accounts.$.page ? Number(q.accounts.$.page) : 0;
      const nextPage = i + 1 < vendorList.length ? String(i + 1) : null;
      return new Response(JSON.stringify({ organization: { accounts: { nodes: vendorList.slice(i, i + 1), nextPage } } }));
    }) as typeof fetch;
  }

  it("mirrors jobs across pages and vendors, keeping the app's job code", async () => {
    const c = testConfig({ JOBTREAD_GRANT_KEY: "k" });
    expect(await syncJobTread(db, c, fakePave([massGreen]))).toEqual({ jobs: 2, vendors: 1 });
    await db.update(jobs).set({ jobCode: "SECL" }).where(eq(jobs.jobtreadJobId, "J1"));

    await syncJobTread(db, c, fakePave([massGreen]));
    const all = await db.select().from(jobs).orderBy(jobs.name);
    expect(all.map((j) => [j.name, j.status, j.jobCode, j.city])).toEqual([
      ["46 Second Lane", "active", "SECL", "Chelmsford"],
      ["Old Job", "closed", null, null],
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

describe("JobTread query size", () => {
  it("stays under JobTread's limit (the old 100-vendor page was refused with 413)", async () => {
    let worst = 0;
    const capture = (async (_url: string, init: RequestInit) => {
      const org = JSON.parse(String(init.body)).query.organization;
      const accounts = org.accounts;
      if (accounts) {
        const fields = accounts.nodes.customFieldValues.$.size;
        const contacts = accounts.nodes.contacts.$.size * (1 + accounts.nodes.contacts.nodes.customFieldValues.$.size);
        worst = Math.max(worst, accounts.$.size * (1 + fields + contacts));
        return new Response(JSON.stringify({ organization: { accounts: { nodes: [], nextPage: null } } }));
      }
      return new Response(JSON.stringify({ organization: { jobs: { nodes: [], nextPage: null } } }));
    }) as typeof fetch;
    const noopDb = { insert: () => ({ values: () => ({ onConflictDoUpdate: async () => undefined }) }) } as unknown as Db;
    await syncJobTread(noopDb, testConfig({ JOBTREAD_GRANT_KEY: "k" }), capture);
    expect(worst).toBeGreaterThan(0);
    expect(worst).toBeLessThanOrEqual(520);
  });
});
