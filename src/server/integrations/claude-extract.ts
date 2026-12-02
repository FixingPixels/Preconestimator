import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { Config } from "../config";
import { BidExtractionWireSchema, EXTRACTION_SYSTEM_PROMPT, fromWire, type BidExtraction } from "../bids/extraction";
import { PermanentTaskError } from "../tasks/registry";

export interface ExtractInput {
  pdf: Buffer;
  fileName: string;
  /** Job, package and known vendors, so names come back in Larkin's terms. */
  context: string;
}

export type Extractor = (input: ExtractInput, signal: AbortSignal) => Promise<BidExtraction>;

/** Reads a bid PDF with Claude and returns it as BidExtraction. */
export function claudeExtractor(c: Config): Extractor {
  if (!c.ANTHROPIC_API_KEY) throw new PermanentTaskError("Claude is not configured (ANTHROPIC_API_KEY)");
  // Retries are left to the task queue (with backoff), so a slow answer can't stack SDK retries past the task's limit.
  const client = new Anthropic({ apiKey: c.ANTHROPIC_API_KEY, maxRetries: 0, timeout: 200_000 });

  return async ({ pdf, fileName, context }, signal) => {
    let response;
    try {
      response = await client.beta.messages.parse(
        {
          model: c.CLAUDE_MODEL,
          max_tokens: 16000,
          // If a safety classifier declines, re-run on Anthropic's recommended fallback model.
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
          output_config: { effort: "high", format: betaZodOutputFormat(BidExtractionWireSchema) },
          system: EXTRACTION_SYSTEM_PROMPT,
          messages: [
            {
              role: "user",
              content: [
                {
                  type: "document",
                  source: { type: "base64", media_type: "application/pdf", data: pdf.toString("base64") },
                  title: fileName,
                },
                { type: "text", text: `${context}\n\nRecord this bid.` },
              ],
            },
          ],
        },
        { signal },
      );
    } catch (err) {
      // 400-class errors (bad PDF, too large, invalid request) won't succeed on retry.
      if (err instanceof Anthropic.BadRequestError || err instanceof Anthropic.AuthenticationError) {
        throw new PermanentTaskError(`Claude rejected the request: ${err.message}`);
      }
      throw err;
    }

    if (response.stop_reason === "refusal") {
      throw new PermanentTaskError(
        `Claude declined to read this document (${response.stop_details?.category ?? "no category"}).`,
      );
    }
    if (response.stop_reason === "max_tokens") throw new Error("Claude's answer was cut off before it finished.");
    if (!response.parsed_output) throw new Error("Claude's answer didn't match the bid format.");
    return fromWire(response.parsed_output);
  };
}
