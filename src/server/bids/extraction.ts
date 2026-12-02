import { z } from "zod";

/*
 * What Claude reads out of a vendor's bid PDF, in two shapes:
 *
 * - The wire schema Claude fills in. Structured outputs allow at most 16
 *   nullable ("union") fields per schema, so text the bid doesn't state comes
 *   back as "" and only amounts are nullable (8 unions).
 * - BidExtraction, what the rest of the app uses: anything not stated is null.
 *
 * Kept trade-neutral; trade specifics (R-values, U-factors) go in `spec`. The
 * extractor must not infer prices, quantities or dates.
 */

const NOT_STATED = '"" if the bid doesn\'t state it';
const text = (description: string) => z.string().describe(`${description}; ${NOT_STATED}`);
const amount = (description: string) => z.number().nullable().describe(`${description}; null if the bid doesn't state it`);

const KINDS = ["base", "alternate", "addon", "allowance", "extra", "tax", "freight"] as const;

export const WireLineSchema = z.object({
  variant: z
    .string()
    .describe('"Base" for the base bid, otherwise the alternate/option label exactly as the vendor names it'),
  kind: z
    .enum(KINDS)
    .describe(
      "base: part of the base bid. alternate: replaces base scope. addon: optional item added to the base. allowance: a priced allowance. extra: priced item outside the requested scope. tax/freight: charges.",
    ),
  section: text(
    'The bid section this line sits under, outermost first, joined with " > ", e.g. "Utilities - Drainage > Drainage - Materials > Drain Pipe"',
  ),
  area: text('Work area / location as labelled, e.g. "Exterior Walls", "Roof Area"'),
  description: z.string().describe("Item description, short and verbatim"),
  spec: text('Performance value as stated, e.g. "R-21", "R-49.2", "U-0.29"'),
  thickness: text('Thickness or depth as stated, e.g. "5.5 in"'),
  material: text('Product or material, e.g. "Open cell spray foam", "Faced fiberglass batt"'),
  quantity: amount("Quantity as a number"),
  unit: text('e.g. "SF", "LF", "EA", "LS"'),
  unitPrice: amount("Price per unit"),
  extendedPrice: amount("Line total, if the bid prices this line"),
});

export const BidExtractionWireSchema = z.object({
  vendor: z.object({
    name: z.string().describe("The company submitting the bid (the contractor), not the customer"),
    salesperson: text("Salesperson or rep"),
    email: text("Vendor email"),
    phone: text("Vendor phone"),
    licenseNumber: text('License number as printed ("NONE ON FILE" if the bid says so)'),
  }),
  quote: z.object({
    number: text("Quote / proposal number"),
    date: text("Quote or issue date as YYYY-MM-DD; \"\" if blank or missing"),
    validUntil: text("YYYY-MM-DD, only if the bid states a date or a period from a stated date"),
    validityTerms: text('Validity as worded, e.g. "valid for 30 days"'),
  }),
  addressedTo: text("Customer name and address the bid is addressed to"),
  jobAddress: text("Job site address"),
  trade: text("Trade"),
  lines: z.array(WireLineSchema),
  sections: z
    .array(z.object({ name: z.string(), total: amount("Section subtotal as stated") }))
    .describe('Top-level pricing sections with their stated subtotals, e.g. "Demolition" 70000. Empty if the bid has none'),
  totals: z.object({
    baseTotal: amount("Base bid total as stated, before optional items"),
    tax: amount("Tax"),
    freight: amount("Freight / delivery"),
    grandTotal: amount("Final total as stated, if different from the base total"),
  }),
  inclusions: z.array(z.string()).describe("Scope the bid explicitly says is included"),
  exclusions: z.array(z.string()).describe("Scope the bid explicitly excludes or says is not included"),
  paymentTerms: text("Deposit, payment timing, late charges, as worded"),
  notes: z
    .array(z.string())
    .describe(
      "Anything a GC estimator should notice: blank or missing fields, internal inconsistencies (e.g. two different thicknesses for one area), unusual terms",
    ),
});

export type BidExtractionWire = z.infer<typeof BidExtractionWireSchema>;

export interface BidLine {
  variant: string;
  kind: (typeof KINDS)[number];
  section: string | null;
  area: string | null;
  description: string;
  spec: string | null;
  thickness: string | null;
  material: string | null;
  quantity: number | null;
  unit: string | null;
  unitPrice: number | null;
  extendedPrice: number | null;
}

export interface BidExtraction {
  vendor: { name: string; salesperson: string | null; email: string | null; phone: string | null; licenseNumber: string | null };
  quote: { number: string | null; date: string | null; validUntil: string | null; validityTerms: string | null };
  addressedTo: string | null;
  jobAddress: string | null;
  trade: string | null;
  lines: BidLine[];
  sections: Array<{ name: string; total: number | null }>;
  totals: { baseTotal: number | null; tax: number | null; freight: number | null; grandTotal: number | null };
  inclusions: string[];
  exclusions: string[];
  paymentTerms: string | null;
  notes: string[];
}

/** "" (and whitespace) → null; everything else trimmed. */
const orNull = (s: string) => (s.trim() === "" ? null : s.trim());

export function fromWire(w: BidExtractionWire): BidExtraction {
  return {
    vendor: {
      name: w.vendor.name.trim(),
      salesperson: orNull(w.vendor.salesperson),
      email: orNull(w.vendor.email),
      phone: orNull(w.vendor.phone),
      licenseNumber: orNull(w.vendor.licenseNumber),
    },
    quote: {
      number: orNull(w.quote.number),
      date: orNull(w.quote.date),
      validUntil: orNull(w.quote.validUntil),
      validityTerms: orNull(w.quote.validityTerms),
    },
    addressedTo: orNull(w.addressedTo),
    jobAddress: orNull(w.jobAddress),
    trade: orNull(w.trade),
    lines: w.lines.map((l) => ({
      variant: orNull(l.variant) ?? "Base",
      kind: l.kind,
      section: orNull(l.section),
      area: orNull(l.area),
      description: l.description.trim(),
      spec: orNull(l.spec),
      thickness: orNull(l.thickness),
      material: orNull(l.material),
      quantity: l.quantity,
      unit: orNull(l.unit),
      unitPrice: l.unitPrice,
      extendedPrice: l.extendedPrice,
    })),
    sections: w.sections.filter((x) => x.name.trim()).map((x) => ({ name: x.name.trim(), total: x.total })),
    totals: { ...w.totals },
    inclusions: w.inclusions.map((x) => x.trim()).filter(Boolean),
    exclusions: w.exclusions.map((x) => x.trim()).filter(Boolean),
    paymentTerms: orNull(w.paymentTerms),
    notes: w.notes.map((x) => x.trim()).filter(Boolean),
  };
}

export const EXTRACTION_SYSTEM_PROMPT = `You read subcontractor and supplier bids for Larkin Builders, a residential general contractor in Massachusetts, and record them as structured data for bid leveling.

Record what the document says. Do not estimate, infer or fill in prices, quantities, dates or specs the bid does not state: leave text fields as "" and amounts as null. A bid priced as a single lump sum has lines with null prices and the total in totals.

Every scope item the bid lists is a line, priced or not, in the order it appears. Options the customer can add or swap are lines too, with kind "addon" or "alternate" and the option's name as variant; put the option's price on its line.

When pricing is grouped under headings with subtotals, the headings are not lines: give each line its section path, and list the top-level sections with their subtotals in sections. When a bid describes the scope in prose and then prices it in a table, the priced rows are the lines (one per row); don't repeat the prose as extra lines. Keep descriptions short and verbatim.

The customer (Larkin Builders or a related Larkin entity) is never the vendor. Boilerplate terms and conditions are not scope; read them only for exclusions, validity and payment terms.`;

/** Checks the app runs itself on every extraction, independent of the model's notes. */
export function reviewExtraction(x: BidExtraction): { computedTotal: number | null; warnings: string[] } {
  const warnings: string[] = [];
  const priced = x.lines.filter((l) => l.kind === "base" && l.variant === "Base" && l.extendedPrice !== null);
  const computedTotal = priced.length ? Math.round(priced.reduce((s, l) => s + l.extendedPrice!, 0) * 100) / 100 : null;

  if (!x.quote.date) warnings.push("No quote date on the bid, so its validity can't be confirmed.");
  if (x.totals.baseTotal === null && x.totals.grandTotal === null) warnings.push("No total found on the bid.");
  if (computedTotal === null && x.lines.some((l) => l.kind === "base"))
    warnings.push("Lump-sum bid: no prices per line, so gaps can't be priced from this bid.");
  if (computedTotal !== null && x.totals.baseTotal !== null && Math.abs(computedTotal - x.totals.baseTotal) > 1)
    warnings.push(
      `Line items add up to $${computedTotal.toLocaleString("en-US")}, but the stated base total is $${x.totals.baseTotal.toLocaleString("en-US")}.`,
    );
  if (x.lines.some((l) => l.kind === "base") && x.lines.every((l) => l.quantity === null))
    warnings.push("No quantities on the bid, so unit costs can't be compared.");
  const stated = x.totals.baseTotal ?? x.totals.grandTotal;
  const subtotals = x.sections.filter((sec) => sec.total !== null);
  if (subtotals.length && stated !== null) {
    const sum = Math.round(subtotals.reduce((n, sec) => n + sec.total!, 0) * 100) / 100;
    if (Math.abs(sum - stated) > 1)
      warnings.push(
        `Section subtotals add up to $${sum.toLocaleString("en-US")}, but the stated total is $${stated.toLocaleString("en-US")}.`,
      );
  }
  if (x.vendor.licenseNumber && /none/i.test(x.vendor.licenseNumber))
    warnings.push(`License number: "${x.vendor.licenseNumber}".`);

  return { computedTotal, warnings: [...warnings, ...x.notes] };
}
