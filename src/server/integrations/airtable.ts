import type { Config } from "../config";

/**
 * Minimal Airtable REST client for the Bid Request Tracker base.
 *
 * - Tables and fields are addressed by ID (returnFieldsByFieldId), never name.
 * - There is deliberately no delete: Larkin Bids never deletes Airtable records.
 * - Every write is checked against WRITABLE_FIELDS, so a computed field
 *   (formula, rollup, count, lookup) or a read-only table can't be written.
 * - Writes go 10 records per request (Airtable's limit); requests are spaced
 *   to stay under ~5 per second per base; HTTP 429 waits 30 seconds and retries.
 */

const API = "https://api.airtable.com/v0";
const BATCH = 10;
const SPACING_MS = 220;
const RATE_LIMIT_WAIT_MS = 30_000;
const MAX_429_RETRIES = 4;

export const TABLES = {
  jobs: "tblqMjnJmZCEfCMYD",
  packages: "tblmZe98Ik8anfGGx",
  vendors: "tblx0AY5kR9cyGuqk",
  bids: "tbleMzsXifN5qaNfR",
} as const;

export const F = {
  jobs: { name: "fldsCe66UPVFdg3Yy", code: "fldr6GhohZDXmaghf", jobtreadId: "fldoe7TPRuzMDKJxA" },
  packages: {
    packageId: "fldK6u9muJKbBFxhS",
    job: "fldpke3MYnHoH7rjY",
    division: "fldBUdvOp9peLMrOg",
    trade: "fldWvw11Wp0RbfRkx",
    status: "fldDSg5GoRgupp1BE",
    scope: "fldMIm0qBs4bCO0hi",
    budgetCost: "fldUQ0mjlGIozeQcL",
    rfbDoc: "fld0F5zWq4EwRAvWQ",
    dueDate: "fldXz2cLfFRouV7HZ",
  },
  vendors: { name: "fldjtw2FIEkf3NODO", jobtreadId: "fld2gsa01ztIPtKIe" },
  bids: {
    bidId: "fldvWdWDw8GeG36bj",
    package: "fldVGZ1lZNkv1hG7j",
    vendor: "fldWvcmEv0112NcPG",
    contact: "fldNW2dWPEpuy69Ou",
    email: "fldvpD6iqXhSeBT47",
    status: "fldWychQOEWy7xwxK",
    sentDate: "fldtVuUSK9SCH0oyF",
    followupsSent: "fldMaeVQ6xCQ88ngr",
    gmailThreadId: "flducmIzQSjYnjDRz",
    receivedDate: "fldPb9P07ty9gHcTZ",
    quoteNumber: "fldAeFMlSw5KdPCIw",
    quoteDate: "fld4gPS20bIO8ap0h",
    validUntil: "fldACbXOxiK8a7Z43",
    bidAmount: "fldSNbb8t8nfKLIDj",
    inclusionsExclusions: "fldrztlIgSgWXoIUL",
    notes: "fld2TlbGHQAC0ZYND",
    /** Lookup (computed): readable, never written. */
    vendorName: "fldVEhcmb3Rmb3Z6T",
  },
} as const;

/** The only fields Larkin Bids may ever write, per table. Everything else is read-only to the app. */
export const WRITABLE_FIELDS: Record<string, ReadonlySet<string>> = {
  [TABLES.bids]: new Set([
    F.bids.bidId,
    F.bids.package,
    F.bids.vendor,
    F.bids.contact,
    F.bids.email,
    F.bids.status,
    F.bids.receivedDate,
    F.bids.quoteNumber,
    F.bids.quoteDate,
    F.bids.validUntil,
    F.bids.bidAmount,
    F.bids.inclusionsExclusions,
    F.bids.notes,
  ]),
};

export class AirtableError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export interface AirtableRecord {
  id: string;
  createdTime?: string;
  fields: Record<string, unknown>;
}

export type Fields = Record<string, unknown>;

export interface AirtableClientOptions {
  fetch?: typeof fetch;
  /** Injected in tests so the 30-second rate-limit wait doesn't actually wait. */
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
}

export function airtableConfigured(c: Config): boolean {
  return Boolean(c.AIRTABLE_TOKEN && c.AIRTABLE_BASE_ID);
}

function assertWritable(tableId: string, fields: Fields) {
  const allowed = WRITABLE_FIELDS[tableId];
  if (!allowed) throw new AirtableError(`Larkin Bids never writes table ${tableId}`, 0);
  const bad = Object.keys(fields).filter((f) => !allowed.has(f));
  if (bad.length) throw new AirtableError(`Refusing to write read-only field(s) ${bad.join(", ")}`, 0);
}

export function airtableClient(c: Config, opts: AirtableClientOptions = {}) {
  if (!c.AIRTABLE_TOKEN || !c.AIRTABLE_BASE_ID) {
    throw new AirtableError("Airtable is not configured (AIRTABLE_TOKEN / AIRTABLE_BASE_ID)", 0);
  }
  const doFetch = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const base = `${API}/${c.AIRTABLE_BASE_ID}`;
  let lastRequestAt = 0;

  async function request<T>(method: "GET" | "POST" | "PATCH", path: string, body?: unknown): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      if (opts.signal?.aborted) throw new AirtableError("Airtable sync stopped (time budget spent)", 0);
      const wait = lastRequestAt + SPACING_MS - Date.now();
      if (wait > 0) await sleep(wait);
      lastRequestAt = Date.now();

      const res = await doFetch(`${base}/${path}`, {
        method,
        headers: { Authorization: `Bearer ${c.AIRTABLE_TOKEN}`, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: opts.signal,
      });
      if (res.status === 429 && attempt < MAX_429_RETRIES) {
        await sleep(RATE_LIMIT_WAIT_MS);
        continue;
      }
      const text = await res.text();
      if (!res.ok) throw new AirtableError(`Airtable ${res.status}: ${text.slice(0, 300)}`, res.status);
      return JSON.parse(text) as T;
    }
  }

  return {
    /** Every record in a table (following `offset`), fields keyed by field ID. */
    async listAll(tableId: string, fieldIds: string[], opts2: { maxRecords?: number } = {}): Promise<AirtableRecord[]> {
      const out: AirtableRecord[] = [];
      let offset: string | undefined;
      do {
        const q = new URLSearchParams({ returnFieldsByFieldId: "true", pageSize: "100" });
        for (const f of fieldIds) q.append("fields[]", f);
        if (offset) q.set("offset", offset);
        if (opts2.maxRecords) q.set("maxRecords", String(opts2.maxRecords));
        const page = await request<{ records: AirtableRecord[]; offset?: string }>("GET", `${tableId}?${q}`);
        out.push(...page.records);
        offset = page.offset;
      } while (offset);
      return out;
    },

    /** Create records, 10 per request; returns them in the order given. */
    async create(tableId: string, rows: Fields[]): Promise<AirtableRecord[]> {
      rows.forEach((f) => assertWritable(tableId, f));
      const out: AirtableRecord[] = [];
      for (let i = 0; i < rows.length; i += BATCH) {
        const res = await request<{ records: AirtableRecord[] }>("POST", tableId, {
          records: rows.slice(i, i + BATCH).map((fields) => ({ fields })),
          typecast: true,
          returnFieldsByFieldId: true,
        });
        out.push(...res.records);
      }
      return out;
    },

    /** Update fields on existing records (PATCH: untouched fields stay), 10 per request. */
    async update(tableId: string, rows: Array<{ id: string; fields: Fields }>): Promise<AirtableRecord[]> {
      rows.forEach((r) => assertWritable(tableId, r.fields));
      const out: AirtableRecord[] = [];
      for (let i = 0; i < rows.length; i += BATCH) {
        const res = await request<{ records: AirtableRecord[] }>("PATCH", tableId, {
          records: rows.slice(i, i + BATCH),
          typecast: true,
          returnFieldsByFieldId: true,
        });
        out.push(...res.records);
      }
      return out;
    },
  };
}

export type AirtableClient = ReturnType<typeof airtableClient>;

/** System page test: read one Jobs record. */
export async function testAirtable(c: Config, fetchImpl: typeof fetch = fetch) {
  const client = airtableClient(c, { fetch: fetchImpl });
  const [job] = await client.listAll(TABLES.jobs, [F.jobs.name, F.jobs.code], { maxRecords: 1 });
  return { base: c.AIRTABLE_BASE_ID, firstJob: job ? String(job.fields[F.jobs.name] ?? job.id) : "(no jobs yet)" };
}
