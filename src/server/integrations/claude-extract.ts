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

/**
 * Room for long bids: a sitework proposal with ~90 priced lines ran past a
 * 16k cap (thinking and the answer share it). Large caps need streaming.
 */
export const EXTRACTION_MAX_TOKENS = 64_000;

/** Reads a bid PDF with Claude and returns it as BidExtraction. */
export function claudeExtractor(c: Config, opts: { fetch?: typeof fetch } = {}): Extractor {
  if (!c.ANTHROPIC_API_KEY) throw new PermanentTaskError("Claude is not configured (ANTHROPIC_API_KEY)");
  // Retries are left to the task queue (with backoff), so a slow answer can't stack SDK retries past the task's limit.
  const client = new Anthropic({ apiKey: c.ANTHROPIC_API_KEY, maxRetries: 0, timeout: 540_000, fetch: opts.fetch });
  // Sent as a plain JSON schema; parsed below only after checking the answer is complete.
  const { parse, ...format } = betaZodOutputFormat(BidExtractionWireSchema);

  return async ({ pdf, fileName, context }, signal) => {
    let message;
    try {
      const stream = client.beta.messages.stream(
        {
          model: c.CLAUDE_MODEL,
          max_tokens: EXTRACTION_MAX_TOKENS,
          // If a safety classifier declines, re-run on Anthropic's recommended fallback model.
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
          output_config: { effort: "high", format },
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
      message = await stream.finalMessage();
    } catch (err) {
      // 400-class errors (bad PDF, too large, invalid request) won't succeed on retry.
      if (err instanceof Anthropic.BadRequestError || err instanceof Anthropic.AuthenticationError) {
        throw new PermanentTaskError(`Claude rejected the request: ${err.message}`);
      }
      throw err;
    }

    if (message.stop_reason === "refusal") {
      throw new PermanentTaskError(
        `Claude declined to read this document (${message.stop_details?.category ?? "no category"}).`,
      );
    }
    if (message.stop_reason === "max_tokens") {
      throw new PermanentTaskError(
        `This bid is too long to read in one pass (over ${EXTRACTION_MAX_TOKENS.toLocaleString()} tokens of output).`,
      );
    }
    const text = message.content
      .filter((b): b is Extract<typeof b, { type: "text" }> => b.type === "text")
      .map((b) => b.text)
      .join("");
    try {
      return fromWire(parse(text));
    } catch {
      throw new Error("Claude's answer didn't match the bid format.");
    }
  };
}
