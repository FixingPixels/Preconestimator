import type { BidExtraction } from "../../src/server/bids/extraction";

/** Modelled on Mass Green's 46 Second Lane proposal: lump sum, quantities, no line prices. */
export const massGreen: BidExtraction = {
  vendor: {
    name: "Mass Green Insulation Inc",
    salesperson: "Bruno Xavier",
    email: "bruno@massgreeninsul.com",
    phone: "(781) 608-2214",
    licenseNumber: null,
  },
  quote: { number: "3047589", date: "2026-11-12", validUntil: "2026-12-12", validityTerms: "valid for 30 days" },
  addressedTo: "Larkin Group LLC, 6 Fondi Road, Haverhill MA 01832",
  jobAddress: "46 2nd Ln, Chelmsford MA 01824",
  trade: "Insulation",
  lines: [
    { variant: "Base", kind: "base", section: null, area: "Underside of Roof", description: "Open cell spray foam 12\"", spec: "R-49.2", thickness: "12 in", material: "Open cell spray foam", quantity: 1100, unit: "SF", unitPrice: null, extendedPrice: null },
    { variant: "Base", kind: "base", section: null, area: "Exterior Walls 2x6", description: "Open cell spray foam 5.5\"", spec: "R-21", thickness: "5.5 in", material: "Open cell spray foam", quantity: 1540, unit: "SF", unitPrice: null, extendedPrice: null },
    { variant: "Base", kind: "base", section: null, area: "Crawl Space Ceiling", description: "Faced fiberglass R-30", spec: "R-30", thickness: null, material: "Faced fiberglass batt", quantity: 1044, unit: "SF", unitPrice: null, extendedPrice: null },
  ],
  sections: [],
  totals: { baseTotal: 12794.34, tax: null, freight: null, grandTotal: null },
  inclusions: ["Firestop pre-inspection, all penetrations between floors", "Thermal barrier paint on exposed foam (crawl space and attic)"],
  exclusions: [],
  paymentTerms: "50% deposit; final payment within 5 business days after inspection; 5% per month interest after 30 days",
  notes: ["Crawl space walls list 2\" in the description but 2.5 in the thickness column."],
};

/** Modelled on Quality Insulation's quote: no quantities, blank issue date, one option. */
export const quality: BidExtraction = {
  vendor: { name: "Quality Insulation", salesperson: "Lee, Thomas M", email: null, phone: "(603) 889-6647", licenseNumber: "NONE ON FILE" },
  quote: { number: "84783912 / 1", date: null, validUntil: null, validityTerms: "Prices firm for 60 days after the Date stated" },
  addressedTo: "Larkin Real Estate Group LLC, PO Box 129, Medfield MA 02052",
  jobAddress: "ADU 46 2nd Ln, Chelmsford MA 01824",
  trade: "Insulation",
  lines: [
    { variant: "Base", kind: "base", section: null, area: "Exterior Walls", description: "R-20 open cell foam 5.5 in", spec: "R-20", thickness: "5.5 in", material: "Open cell spray foam", quantity: null, unit: null, unitPrice: null, extendedPrice: null },
    { variant: "Base", kind: "base", section: null, area: "Roof Area", description: "R-49 open cell foam 13.5 in", spec: "R-49", thickness: "13.5 in", material: "Open cell spray foam", quantity: null, unit: null, unitPrice: null, extendedPrice: null },
    { variant: "R21 Basement Exterior Walls", kind: "addon", section: null, area: "Basement Exterior Walls", description: "R-21 closed cell foam 2.75 in", spec: "R-21", thickness: "2.75 in", material: "Closed cell spray foam", quantity: null, unit: null, unitPrice: null, extendedPrice: 447 },
  ],
  sections: [],
  totals: { baseTotal: 9291, tax: null, freight: null, grandTotal: null },
  inclusions: [],
  exclusions: ["Draft stop, fire block, fire stop and fire rated caulking unless specifically listed"],
  paymentTerms: "Payment in full as stated on invoice; 1.5% per month on past due",
  notes: [],
};
