import type { Config } from "../config";

/** Confirms the API key works and the configured model is available. */
export async function testClaude(c: Config, fetchImpl: typeof fetch = fetch) {
  if (!c.ANTHROPIC_API_KEY) throw new Error("Claude is not configured (ANTHROPIC_API_KEY)");
  const res = await fetchImpl(`https://api.anthropic.com/v1/models/${encodeURIComponent(c.CLAUDE_MODEL)}`, {
    headers: { "x-api-key": c.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
  });
  if (!res.ok) throw new Error(`Claude API ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const model = (await res.json()) as { id: string; display_name?: string };
  return { model: model.display_name ?? model.id };
}
