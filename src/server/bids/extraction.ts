import { z } from "zod";

/**
 * What Claude reads out of a vendor's bid PDF. Kept trade-neutral; trade
 * specifics (R-values, U-factors) go in `spec`. Everything the document
 * doesn't state is null: the extractor must not infer prices or quantities.
 */
export const BidLineSchema = z.object({
  variant: z
    .string()
    .describe('"Base" for the base bid, otherwise the alternate/option label exactly as the vendor names it'),
  kind: z
    .enum(["base", "alternate", "addon", "allowance", "extra", "tax", "freight"])
    .describe(
      "base: part of the base bid. alternate: replaces base scope. addon: optional item added to the base. allowance: a priced allowance. extra: priced item outside the requested scope. tax/freight: charges.",
    ),
  area: z.string().nullable().describe('Work area / location as labelled, e.g. "Exterior Walls", "Roof Area"'),
  description: z.string().describe("Item description, verbatim where practical"),
  spec: z.string().nullable().describe('Performance value as stated, e.g. "R-21", "R-49.2", "U-0.29"'),
  thickness: z.string().nullable().describe('Thickness or depth as stated, e.g. "5.5 in"'),
  material: z.string().nullable().describe('Product or material, e.g. "Open cell spray foam", "Faced fiberglass batt"'),
  quantity: z.number().nullable(),
  unit: z.string().nullable().describe('e.g. "SF", "LF", "EA", "LS"'),
  unitPrice: z.number().nullable(),
  extendedPrice: z.number().nullable().describe("Line total if the bid prices this line; null if not priced"),
});

export const BidExtractionSchema = z.object({
  vendor: z.object({
    name: z.string().describe("The company submitting the bid (the contractor), not the customer"),
    salesperson: z.string().nullable(),
    email: z.string().nullable(),
    phone: z.string().nullable(),
    licenseNumber: z.string().nullable().describe('As printed; "NONE ON FILE" if the bid says so'),
  }),
  quote: z.object({
    number: z.string().nullable(),
    date: z.string().nullable().describe("Quote/issue date as YYYY-MM-DD; null if blank or missing"),
    validUntil: z.string().nullable().describe("YYYY-MM-DD only if the bid states a date or a period from a stated date"),
    validityTerms: z.string().nullable().describe('Validity as worded, e.g. "valid for 30 days"'),
  }),
  addressedTo: z.string().nullable().describe("Customer name and address the bid is addressed to"),
  jobAddress: z.string().nullable(),
  trade: z.string().nullable(),
  lines: z.array(BidLineSchema),
  totals: z.object({
    baseTotal: z.number().nullable().describe("Base bid total as stated, before optional items"),
    tax: z.number().nullable(),
    freight: z.number().nullable(),
    grandTotal: z.number().nullable().describe("Final total as stated, if different from the base total"),
  }),
  inclusions: z.array(z.string()).describe("Scope the bid explicitly says is included"),
  exclusions: z.array(z.string()).describe("Scope the bid explicitly excludes or says is not included"),
  paymentTerms: z.string().nullable().describe("Deposit, payment timing, late charges, as worded"),
  notes: z
    .array(z.string())
    .describe(
      "Anything a GC estimator should notice: blank or missing fields, internal inconsistencies (e.g. two different thicknesses for one area), unusual terms",
    ),
});

export type BidExtraction = z.infer<typeof BidExtractionSchema>;
export type BidLine = z.infer<typeof BidLineSchema>;

export const EXTRACTION_SYSTEM_PROMPT = `You read subcontractor and supplier bids for Larkin Builders, a residential general contractor in Massachusetts, and record them as structured data for bid leveling.

Record what the document says. Do not estimate, infer or fill in prices, quantities, dates or specs the bid does not state: use null. A bid priced as a single lump sum has lines with null prices and the total in totals.

Every scope item the bid lists is a line, priced or not, in the order it appears. Options the customer can add or swap are lines too, with kind "addon" or "alternate" and the option's name as variant; put the option's price on its line.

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
  if (x.vendor.licenseNumber && /none/i.test(x.vendor.licenseNumber))
    warnings.push(`License number: "${x.vendor.licenseNumber}".`);

  return { computedTotal, warnings: [...warnings, ...x.notes] };
}
