import type { PaveCostItem } from "../../src/server/integrations/jobtread-budget";

const trade = { id: "22PgLK433Uqy", name: "Trade Work", parentCostGroup: null };
const item = (id: string, name: string, cost: number, code: [string, string], description: string | null = null): PaveCostItem => ({
  id,
  name,
  description,
  cost,
  price: cost,
  costGroup: trade,
  costCode: { number: code[0], name: code[1] },
  costType: { name: "Subcontractor" },
});

/** A slice of 40 Oak St's JobTread budget as the API returns it (Dec 2026). */
export const fortyOak: PaveCostItem[] = [
  {
    id: "22PgLK5MiETZ",
    name: "General Conditions",
    description: null,
    cost: 715111,
    price: 715111,
    costGroup: { id: "22PgLK3fmQpY", name: "General Conditions", parentCostGroup: null },
    costCode: { number: "5-1300", name: "FIELD OFFICE EXPENSE" },
    costType: { name: "Other" },
  },
  item("22PgLKABBJJc", "07 10 00 Dampproofing / Waterproofing", 22379, ["3-2100", "FOOTING AND FOUNDATIONS"]),
  item("22PgLKAVsReN", "07 22 00 Thermal Insulation & Firestopping", 338147, ["3-4700", "INSULATION"]),
  item("22PgLKAhzfNe", "07 46 00 Siding", 333850, ["3-3140", "Materials - Siding Materials"]),
  item("22PgLKAvp6Ds", "07 50 00 Roofing", 393866, ["3-3120", "Materials - Roof Materials"]),
  item("22PgLKB8XvP8", "07 81 00 Fireproofing", 53709, ["3-4700", "INSULATION"], "Applied fireproofing at steel members"),
  item(
    "22PgLKFarvzR",
    "31 00 00 Sitework",
    850000,
    ["3-2000", "EXCAVATION - BACKFILL"],
    "Erosion control, site demo, earthwork & building prep, utilities, retaining walls.",
  ),
  item("22PgLKFpBCmd", "32 90 00 Landscaping", 174720, ["3-6100", "LANDSCAPING"]),
];

/** More of 40 Oak St's real JobTread lines, for the suggestion rules. */
export const fortyOakMore: PaveCostItem[] = [
  item("22PgLK9P3Tmh", "05 10 00 Structural Steel & Misc. Metals", 728252, ["3-3100", "FRAMING MATERIALS"]),
  item("22PgLK9aBegz", "06 10 00 Rough Carpentry", 1578842, ["3-3100", "FRAMING MATERIALS"]),
  item("22PgLK9mXde2", "06 20 00 Finish Carpentry", 235234, ["3-5200", "INTERIOR TRIM"]),
  item("22PgLKDQZ8G7", "10 44 00 Specialties - Fire Extinguishers", 5498, ["3-5200", "INTERIOR TRIM"]),
  item("22PgLKEn8Nd9", "21 00 00 Fire Suppression", 358060, ["3-3600", "PLUMBING"]),
  item("22PgLKFNEip3", "26 00 00 Electrical & Fire Alarm", 1532727, ["3-3700", "ELECTRICAN"]),
];
