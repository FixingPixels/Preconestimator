/**
 * Local demo only: loads a slice of 40 Oak St's real JobTread budget (through
 * the real sync code, with JobTread stubbed) plus a Site Work package with a
 * DAW-style bid, to see the budget pages without a JobTread key.
 *   PGDATABASE=... npx tsx tests/fixtures/seed-40-oak.ts
 */
import { eq } from "drizzle-orm";
import { getDb, closeDb } from "../../src/server/db/client";
import { loadConfig } from "../../src/server/config";
import { jobs, packages } from "../../src/server/db/schema";
import { syncJobBudget } from "../../src/server/integrations/jobtread-budget";
import { acceptUpload, applyExtraction } from "../../src/server/bids/intake";
import { fortyOak } from "./budget-40-oak";
import { quality } from "./extractions";

const db = getDb();
const config = loadConfig({ ...process.env, JOBTREAD_GRANT_KEY: "stub" });
const [job] = await db.select().from(jobs).where(eq(jobs.name, "40 Oak St"));
if (!job) throw new Error('Create a job named "40 Oak St" first (or run a JobTread sync).');
await db.update(jobs).set({ jobtreadJobId: "22Pfc8kNyuHu", jobCode: "OAK", city: "Peabody" }).where(eq(jobs.id, job.id));

const stub = (async () => new Response(JSON.stringify({ job: { costItems: { nodes: fortyOak, nextPage: null } } }))) as unknown as typeof fetch;
console.log(await syncJobBudget(db, config, job.id, stub));

const [pkg] = await db
  .insert(packages)
  .values({ jobId: job.id, packageCode: "OAK-31", trade: "Site Work", csiDivision: "31" })
  .onConflictDoNothing()
  .returning();
if (pkg) {
  const up = await acceptUpload(db, { packageId: pkg.id, fileName: "DAW 40 Oak.pdf", data: Buffer.from("%PDF-1.7 daw") });
  await applyExtraction(db, up.documentId, {
    ...quality,
    vendor: { name: "DAW Site Contractors LLC", salesperson: "David A. Welch Jr.", email: "dwelch@dawsitecontractors.com", phone: null, licenseNumber: null },
    quote: { number: "25-020-1", date: "2026-05-27", validUntil: "2026-06-26", validityTerms: null },
    lines: [
      { variant: "Base", kind: "base", section: "Demolition", area: null, description: "Demo Existing Structure", spec: null, thickness: null, material: null, quantity: 1, unit: "Lump Sum", unitPrice: 45000, extendedPrice: 45000 },
    ],
    sections: [{ name: "Demolition", total: 70000 }],
    totals: { baseTotal: 1445601.29, tax: null, freight: null, grandTotal: null },
  });
}
await closeDb();
