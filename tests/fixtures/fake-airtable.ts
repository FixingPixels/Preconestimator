import { F, TABLES, WRITABLE_FIELDS, type AirtableRecord } from "../../src/server/integrations/airtable";

/** IDs of every computed Bids field in the live base (lookups, rollups, count, formulas). */
export const COMPUTED_BID_FIELDS = [
  "fldVEhcmb3Rmb3Z6T",
  "fld09YqoJA4zjdSeg",
  "fld3cV2VnyudxLUYW",
  "fldVxGChLUaDAlboa",
  "fldLQmQaeCEsSK5bT",
  "fldojZYm1yuVv2faj",
  "fldmhMfat4R7bLFTM",
  "fldeAwLWUEw6tHUE7",
  "fld1jHAepGu67xhWh",
  "fldyO9ObSBH10Re3o",
  "fldpS4c2ToUWI0u4C",
];

export interface Recorded {
  method: string;
  table: string;
  body: any;
}

/**
 * In-memory Airtable for one base: lists with offset paging (2 per page, to
 * exercise it), creates and patches records, can answer 429 first, and records
 * every request.
 */
export function fakeAirtable(seed: Partial<Record<keyof typeof TABLES, AirtableRecord[]>>, opts: { rateLimitFirst?: number } = {}) {
  const tables = new Map<string, AirtableRecord[]>(
    (Object.keys(TABLES) as Array<keyof typeof TABLES>).map((k) => [TABLES[k], structuredClone(seed[k] ?? [])]),
  );
  const requests: Recorded[] = [];
  let rateLimited = opts.rateLimitFirst ?? 0;
  let nextId = 1;

  const fetchImpl = (async (url: string, init: RequestInit) => {
    const u = new URL(url);
    const table = u.pathname.split("/").pop()!;
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ method, table, body });
    if (rateLimited > 0) {
      rateLimited--;
      return new Response(JSON.stringify({ errors: [{ error: "RATE_LIMIT_REACHED" }] }), { status: 429 });
    }
    const rows = tables.get(table);
    if (!rows) return new Response("not found", { status: 404 });

    if (method === "GET") {
      const start = Number(u.searchParams.get("offset") ?? 0);
      const max = Number(u.searchParams.get("maxRecords") ?? Infinity);
      const end = Math.min(start + 2, max);
      const records = rows.slice(start, end);
      const offset = end < Math.min(rows.length, max) ? String(end) : undefined;
      return new Response(JSON.stringify({ records, ...(offset ? { offset } : {}) }));
    }
    if (method === "POST") {
      const created = body.records.map((r: { fields: Record<string, unknown> }) => {
        const rec: AirtableRecord = { id: `recNEW${String(nextId++).padStart(11, "0")}`, fields: { ...r.fields } };
        // Mimic the lookup Airtable computes from the Vendor link.
        rows.push(rec);
        return rec;
      });
      return new Response(JSON.stringify({ records: created }));
    }
    if (method === "PATCH") {
      const updated = body.records.map((r: { id: string; fields: Record<string, unknown> }) => {
        const rec = rows.find((x) => x.id === r.id)!;
        Object.assign(rec.fields, r.fields);
        return rec;
      });
      return new Response(JSON.stringify({ records: updated }));
    }
    return new Response("method not allowed", { status: 405 });
  }) as unknown as typeof fetch;

  return {
    fetchImpl,
    requests,
    rows: (table: keyof typeof TABLES) => tables.get(TABLES[table])!,
    /** Every field ID written by any request. */
    writtenFields: () =>
      requests
        .filter((r) => r.method !== "GET")
        .flatMap((r) => r.body.records.flatMap((rec: { fields: Record<string, unknown> }) => Object.keys(rec.fields))),
    writable: WRITABLE_FIELDS[TABLES.bids],
  };
}

// ---------------------------------------------------------------- the live base's 40 Oak rows

export const AT = {
  job: { id: "recBGV8jsC4I8DuBt", fields: { [F.jobs.name]: "40 Oak St", [F.jobs.code]: "OAK", [F.jobs.jobtreadId]: "22Pfc8kNyuHu" } },
  insulation: {
    id: "rec6cFegwU69eIqVc",
    fields: {
      [F.packages.packageId]: "OAK-07B",
      [F.packages.job]: ["recBGV8jsC4I8DuBt"],
      [F.packages.division]: "07",
      [F.packages.trade]: "Insulation",
      [F.packages.status]: "Draft",
      [F.packages.dueDate]: "2026-11-10",
    },
  },
  excavation: {
    id: "recs3OsOIOnjx72Hc",
    fields: {
      [F.packages.packageId]: "OAK-31",
      [F.packages.job]: ["recBGV8jsC4I8DuBt"],
      [F.packages.division]: "31",
      [F.packages.trade]: "Excavation",
      [F.packages.status]: "Draft",
      [F.packages.dueDate]: "2026-11-10",
    },
  },
  massGreen: { id: "recIbb152VDpRpnu6", fields: { [F.vendors.name]: "Mass Green Insulation", [F.vendors.jobtreadId]: "22PhrFseFzz4" } },
  quality: { id: "rec8IJ4YtADfPOxJg", fields: { [F.vendors.name]: "Quality Insulation", [F.vendors.jobtreadId]: "22Pj2ig7T9br" } },
  gauthier: { id: "recKvRWTOJ5HmovYe", fields: { [F.vendors.name]: "Gauthier Insulation, Inc.", [F.vendors.jobtreadId]: "22PfcFgnRaZG" } },
};
