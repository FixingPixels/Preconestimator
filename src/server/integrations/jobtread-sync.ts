import { and, isNotNull, notInArray } from "drizzle-orm";
import type { Config } from "../config";
import type { Db } from "../db/client";
import { jobs, vendors } from "../db/schema";
import { paveQuery } from "./jobtread";

/**
 * Mirrors JobTread jobs and vendor accounts into the app. JobTread stays the
 * source of truth: rows are keyed by JobTread ID and only JobTread-owned
 * columns are overwritten (a job's code, set in the app, is kept).
 */

/**
 * JobTread refuses a query whose worst case is too large (HTTP 413), counting
 * page size × (1 + everything each node nests) before running it. Measured
 * against the live API: 520 is accepted, 1,040 is refused. Jobs nest nothing;
 * vendors carry custom fields and contacts, so they come 10 at a time:
 * 10 × (1 + 20 fields + 5 contacts × (1 + 5 fields)) = 510, a shape the live
 * API accepted.
 */
const JOB_PAGE_SIZE = 100;
const VENDOR_PAGE_SIZE = 10;
/** Personal mail providers: never used to recognise a vendor by sender domain. */
const FREE_MAIL = new Set([
  "gmail.com",
  "yahoo.com",
  "hotmail.com",
  "outlook.com",
  "aol.com",
  "icloud.com",
  "comcast.net",
  "verizon.net",
  "msn.com",
  "live.com",
  "me.com",
]);

interface CustomFieldValue {
  value: unknown;
  customField: { name: string };
}

export interface PaveVendor {
  id: string;
  name: string;
  archivedAt: string | null;
  customFieldValues: { nodes: CustomFieldValue[] };
  contacts: { nodes: Array<{ name: string; customFieldValues: { nodes: CustomFieldValue[] } }> };
}

export interface PaveJob {
  id: string;
  name: string;
  number: string | null;
  closedOn: string | null;
  location: { address: string | null; city: string | null } | null;
}

type Fetch = typeof fetch;

/** Follow JobTread's nextPage tokens until the connection is exhausted. */
async function fetchAll<T>(
  c: Config,
  connection: "jobs" | "accounts",
  pageSize: number,
  args: Record<string, unknown>,
  nodes: Record<string, unknown>,
  fetchImpl: Fetch,
): Promise<T[]> {
  const out: T[] = [];
  let page: string | null = null;
  do {
    const data: { organization: Record<string, { nodes: T[]; nextPage: string | null }> } = await paveQuery(
      c,
      {
        organization: {
          $: { id: c.JOBTREAD_ORG_ID },
          [connection]: {
            $: { ...args, size: pageSize, ...(page ? { page } : {}) },
            nodes,
            nextPage: {},
          },
        },
      },
      fetchImpl,
    );
    const conn = data.organization[connection];
    out.push(...conn.nodes);
    page = conn.nextPage;
  } while (page);
  return out;
}

/**
 * Custom field values by field name. A multi-select field (Trade) comes back
 * as one value per selected option, so every name maps to a list.
 */
function fieldMap(values: CustomFieldValue[]) {
  const map = new Map<string, unknown[]>();
  for (const v of values) map.set(v.customField.name, [...(map.get(v.customField.name) ?? []), v.value]);
  return { get: (name: string) => map.get(name)?.[0], all: (name: string) => map.get(name) ?? [] };
}

const asString = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/**
 * Trade options as selected. Option names can contain commas ("Framing,
 * Siding, Walls"), so values are never split, only flattened and de-duplicated.
 */
export function parseTrades(values: unknown[]): string[] {
  return [...new Set(values.flat().map((t) => String(t ?? "").trim()).filter(Boolean))];
}

/** "Gauthier Insulation, Inc." → "Gauthier Insulation" */
export function shortVendorName(name: string): string {
  return name
    .replace(/[,.]?\s+(inc|llc|l\.l\.c|corp|corporation|co|company|ltd|limited)\.?$/i, "")
    .replace(/[,.\s]+$/, "")
    .trim();
}

export function emailDomain(email: string | null | undefined): string | null {
  const domain = email?.split("@")[1]?.trim().toLowerCase();
  return domain && !FREE_MAIL.has(domain) ? domain : null;
}

export function mapVendor(v: PaveVendor) {
  const fields = fieldMap(v.customFieldValues.nodes);
  const contacts = v.contacts.nodes.map((ct) => ({ name: ct.name, fields: fieldMap(ct.customFieldValues.nodes) }));
  const primary = contacts[0];
  const accountEmail = asString(fields.get("Email"));
  const contactEmail = primary ? asString(primary.fields.get("Email")) : null;
  const emails = [accountEmail, ...contacts.map((ct) => asString(ct.fields.get("Email")))];
  const coi = asString(fields.get("COI Expires"));

  return {
    jobtreadAccountId: v.id,
    name: v.name,
    shortName: shortVendorName(v.name),
    type: asString(fields.get("Type")),
    trades: parseTrades(fields.all("Trade")),
    contactName: primary?.name ?? null,
    email: contactEmail ?? accountEmail,
    phone: asString(fields.get("Phone")) ?? (primary ? asString(primary.fields.get("Mobile")) : null),
    emailDomains: [...new Set(emails.map(emailDomain).filter((d): d is string => d !== null))],
    coiExpires: coi ? coi.slice(0, 10) : null,
    active: v.archivedAt === null,
  };
}

export function mapJob(j: PaveJob) {
  return {
    jobtreadJobId: j.id,
    name: j.name,
    number: j.number,
    address: j.location?.address ?? null,
    city: j.location?.city?.trim() || null,
    status: (j.closedOn ? "closed" : "active") as "active" | "closed",
  };
}

const fieldsQuery = (size: number) => ({ $: { size }, nodes: { value: {}, customField: { name: {} } } });

export async function syncJobTread(db: Db, c: Config, fetchImpl: Fetch = fetch) {
  const [jtJobs, jtVendors] = await Promise.all([
    fetchAll<PaveJob>(c, "jobs", JOB_PAGE_SIZE, {}, { id: {}, name: {}, number: {}, closedOn: {}, location: { address: {}, city: {} } }, fetchImpl),
    fetchAll<PaveVendor>(
      c,
      "accounts",
      VENDOR_PAGE_SIZE,
      { where: ["type", "vendor"] },
      {
        id: {},
        name: {},
        archivedAt: {},
        customFieldValues: fieldsQuery(20),
        contacts: { $: { size: 5 }, nodes: { name: {}, customFieldValues: fieldsQuery(5) } },
      },
      fetchImpl,
    ),
  ]);

  const now = new Date();
  for (const j of jtJobs.map(mapJob)) {
    await db
      .insert(jobs)
      .values({ ...j, lastSyncedAt: now })
      .onConflictDoUpdate({
        target: jobs.jobtreadJobId,
        set: { name: j.name, number: j.number, address: j.address, city: j.city, status: j.status, lastSyncedAt: now, updatedAt: now },
      });
  }
  for (const v of jtVendors.map(mapVendor)) {
    await db
      .insert(vendors)
      .values(v)
      .onConflictDoUpdate({
        target: vendors.jobtreadAccountId,
        set: { ...v, updatedAt: now },
      });
  }
  // A vendor deleted in JobTread disappears from the listing: mark it inactive rather than deleting.
  const seen = jtVendors.map((v) => v.id);
  if (seen.length > 0) {
    await db
      .update(vendors)
      .set({ active: false, updatedAt: now })
      .where(and(isNotNull(vendors.jobtreadAccountId), notInArray(vendors.jobtreadAccountId, seen)));
  }
  return { jobs: jtJobs.length, vendors: jtVendors.length };
}
