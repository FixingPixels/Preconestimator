import { describe, it, expect } from "vitest";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { BidExtractionWireSchema, fromWire, type BidExtractionWire } from "../src/server/bids/extraction";

/** Fields the API counts as unions: `type: [..]` arrays or `anyOf`. */
function countUnions(node: unknown): number {
  if (!node || typeof node !== "object") return 0;
  const o = node as Record<string, unknown>;
  const self = Array.isArray(o.type) || Array.isArray(o.anyOf) ? 1 : 0;
  return self + Object.values(o).reduce<number>((n, v) => n + countUnions(v), 0);
}

describe("extraction schema sent to Claude", () => {
  it("stays within the API's limit of 16 union-typed fields", () => {
    // The API rejected the first version with 24.
    const { schema } = betaZodOutputFormat(BidExtractionWireSchema) as unknown as { schema: unknown };
    expect(countUnions(schema)).toBeLessThanOrEqual(16);
  });

  it('turns "" back into null and trims text', () => {
    const wire: BidExtractionWire = {
      vendor: { name: " Quality Insulation ", salesperson: "Lee, Thomas M", email: "", phone: " ", licenseNumber: "NONE ON FILE" },
      quote: { number: "84783912 / 1", date: "", validUntil: "", validityTerms: "Prices firm for 60 days" },
      addressedTo: "Larkin Real Estate Group LLC",
      jobAddress: "",
      trade: "Insulation",
      lines: [
        { variant: "", kind: "base", section: "", area: "Exterior Walls", description: "R-20 open cell", spec: "R-20", thickness: "5.5 in", material: "", quantity: null, unit: "", unitPrice: null, extendedPrice: null },
      ],
      sections: [],
      totals: { baseTotal: 9291, tax: null, freight: null, grandTotal: null },
      inclusions: ["", "Air sealing"],
      exclusions: [],
      paymentTerms: "",
      notes: [" "],
    };
    const x = fromWire(wire);
    expect(x.vendor).toEqual({ name: "Quality Insulation", salesperson: "Lee, Thomas M", email: null, phone: null, licenseNumber: "NONE ON FILE" });
    expect(x.quote.date).toBeNull();
    expect(x.jobAddress).toBeNull();
    expect(x.lines[0]).toMatchObject({ variant: "Base", material: null, unit: null, spec: "R-20" });
    expect(x.inclusions).toEqual(["Air sealing"]);
    expect(x.paymentTerms).toBeNull();
    expect(x.notes).toEqual([]);
  });
});
