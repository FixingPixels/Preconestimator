import type { Config } from "../config";

/**
 * JobTread Pave API: POST JSON queries to https://api.jobtread.com/pave with
 * the grant key under query.$. Queries are JSON objects, not GraphQL.
 */
const PAVE_URL = "https://api.jobtread.com/pave";

export class JobTreadError extends Error {}

export type PaveQuery = Record<string, unknown>;

export function jobtreadConfigured(c: Config): boolean {
  return Boolean(c.JOBTREAD_GRANT_KEY);
}

export async function paveQuery<T = unknown>(
  c: Config,
  query: PaveQuery,
  fetchImpl: typeof fetch = fetch,
): Promise<T> {
  if (!c.JOBTREAD_GRANT_KEY) throw new JobTreadError("JobTread is not configured (JOBTREAD_GRANT_KEY)");
  const res = await fetchImpl(PAVE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query: { $: { grantKey: c.JOBTREAD_GRANT_KEY }, ...query } }),
  });
  const text = await res.text();
  if (!res.ok) throw new JobTreadError(`JobTread ${res.status}: ${text.slice(0, 500)}`);
  return JSON.parse(text) as T;
}

/** Confirms the grant key works and points at the expected organization. */
export async function testJobTread(c: Config, fetchImpl: typeof fetch = fetch) {
  const data = await paveQuery<{ organization?: { id: string; name: string } }>(
    c,
    { organization: { $: { id: c.JOBTREAD_ORG_ID }, id: {}, name: {} } },
    fetchImpl,
  );
  if (!data.organization) throw new JobTreadError(`Organization ${c.JOBTREAD_ORG_ID} not visible to this grant key`);
  return { organization: data.organization.name };
}
