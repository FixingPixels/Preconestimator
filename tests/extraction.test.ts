import { describe, it, expect } from "vitest";
import { reviewExtraction } from "../src/server/bids/extraction";
import { massGreen, quality } from "./fixtures/extractions";

describe("reviewExtraction", () => {
  it("flags a lump-sum bid but not its total", () => {
    const r = reviewExtraction(massGreen);
    expect(r.computedTotal).toBeNull();
    expect(r.warnings).toContain("Lump-sum bid: no prices per line, so gaps can't be priced from this bid.");
    expect(r.warnings.some((w) => /quote date/.test(w))).toBe(false);
    // the model's own notes are carried through
    expect(r.warnings).toContain(massGreen.notes[0]);
  });

  it("flags a blank date, missing quantities and the license line", () => {
    const w = reviewExtraction(quality).warnings;
    expect(w.some((x) => /No quote date/.test(x))).toBe(true);
    expect(w.some((x) => /No quantities/.test(x))).toBe(true);
    expect(w.some((x) => /NONE ON FILE/.test(x))).toBe(true);
  });

  it("checks that priced lines add up to the stated total, ignoring options", () => {
    const priced = {
      ...quality,
      lines: [
        { ...quality.lines[0], quantity: 100, extendedPrice: 5000 },
        { ...quality.lines[1], quantity: 100, extendedPrice: 4000 },
        quality.lines[2],
      ],
    };
    const r = reviewExtraction(priced);
    expect(r.computedTotal).toBe(9000);
    expect(r.warnings.some((w) => /add up to \$9,000/.test(w))).toBe(true);
    expect(reviewExtraction({ ...priced, totals: { ...priced.totals, baseTotal: 9000 } }).warnings.some((w) => /add up/.test(w))).toBe(false);
  });
});

describe("section subtotals", () => {
  // DAW Site Contractors, 40 Oak St: seven sections adding up to the stated total.
  const daw = {
    ...quality,
    vendor: { ...quality.vendor, licenseNumber: null },
    quote: { ...quality.quote, date: "2026-05-27" },
    sections: [
      { name: "Mobilization", total: 68000 },
      { name: "Demolition", total: 70000 },
      { name: "Earthwork", total: 312283.1 },
      { name: "Utilities - Drainage", total: 653093.3 },
      { name: "Utilities - Sewer", total: 18972.58 },
      { name: "Utilities - Water", total: 219240.71 },
      { name: "Paving", total: 104011.6 },
    ],
    totals: { baseTotal: 1445601.29, tax: null, freight: null, grandTotal: null },
  };

  it("accepts sections that add up to the total", () => {
    expect(reviewExtraction(daw).warnings.some((w) => /Section subtotals/.test(w))).toBe(false);
  });

  it("flags sections that don't", () => {
    const off = { ...daw, sections: daw.sections.slice(1) };
    expect(reviewExtraction(off).warnings).toContain(
      "Section subtotals add up to $1,377,601.29, but the stated total is $1,445,601.29.",
    );
  });
});
