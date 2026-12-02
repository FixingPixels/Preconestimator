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

const PAGE_SIZE = 100;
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
  location: { address: string | null } | null;
}

type Fetch = typeof fetch;

/** Follow JobTread's nextPage tokens until the connection is exhausted. */
async function fetchAll<T>(
  c: Config,
  connection: "jobs" | "accounts",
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
            $: { ...args, size: PAGE_SIZE, ...(page ? { page } : {}) },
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

const fieldMap = (values: CustomFieldValue[]) => new Map(values.map((v) => [v.customField.name, v.value]));

const asString = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Trade is a multi-select: JobTread may return an array or a comma-separated string. */
export function parseTrades(v: unknown): string[] {
  const list = Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : [];
  return [...new Set(list.map((t) => String(t).trim()).filter(Boolean))];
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
    trades: parseTrades(fields.get("Trade")),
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
    status: (j.closedOn ? "closed" : "active") as "active" | "closed",
  };
}

const customFields = { $: { size: 25 }, nodes: { value: {}, customField: { name: {} } } };

export async function syncJobTread(db: Db, c: Config, fetchImpl: Fetch = fetch) {
  const [jtJobs, jtVendors] = await Promise.all([
    fetchAll<PaveJob>(c, "jobs", {}, { id: {}, name: {}, number: {}, closedOn: {}, location: { address: {} } }, fetchImpl),
    fetchAll<PaveVendor>(
      c,
      "accounts",
      { where: ["type", "vendor"] },
      {
        id: {},
        name: {},
        archivedAt: {},
        customFieldValues: customFields,
        contacts: { $: { size: 10 }, nodes: { name: {}, customFieldValues: customFields } },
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
        set: { name: j.name, number: j.number, address: j.address, status: j.status, lastSyncedAt: now, updatedAt: now },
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
