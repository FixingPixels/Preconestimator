import type { JobSummary } from "./api";

export const NO_TOWN = "No town";

/**
 * The job's town as JobTread records it. Before the first sync that fills it
 * in, fall back to the part of the address before the state
 * ("46 Second Lane, Chelmsford, MA 01824" → "Chelmsford").
 */
export function townOf(j: Pick<JobSummary, "city" | "address">): string {
  if (j.city?.trim()) return j.city.trim();
  const parts = (j.address ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  return parts.length >= 3 ? parts[parts.length - 2] : NO_TOWN;
}
