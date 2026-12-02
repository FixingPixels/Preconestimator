import { describe, it, expect } from "vitest";
import { claudeExtractor, EXTRACTION_MAX_TOKENS } from "../src/server/integrations/claude-extract";
import { PermanentTaskError } from "../src/server/tasks/registry";
import type { BidExtractionWire } from "../src/server/bids/extraction";
import { testConfig } from "./helpers";

/** A streamed Messages API answer, as server-sent events, carrying `text` and ending with `stopReason`. */
function sse(text: string, stopReason: string): Response {
  const events: Array<[string, unknown]> = [
    [
      "message_start",
      {
        type: "message_start",
        message: {
          id: "msg_test",
          type: "message",
          role: "assistant",
          model: "claude-opus-5-5",
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 1000, output_tokens: 1 },
        },
      },
    ],
    ["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }],
    ["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    ["message_delta", { type: "message_delta", delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 500 } }],
    ["message_stop", { type: "message_stop" }],
  ];
  const body = events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join("");
  return new Response(body, { headers: { "content-type": "text/event-stream" } });
}

const answer: BidExtractionWire = {
  vendor: { name: "DAW Site Contractors LLC", salesperson: "David A. Welch Jr.", email: "dwelch@dawsitecontractors.com", phone: "(978) 870-8978", licenseNumber: "" },
  quote: { number: "25-020-1", date: "2026-05-27", validUntil: "2026-06-26", validityTerms: "" },
  addressedTo: "Patrick Larkin, Larkin & Larkin Development",
  jobAddress: "40 Oak St Peabody, MA 01960",
  trade: "Sitework",
  lines: [
    { variant: "Base", kind: "base", section: "Demolition", area: "", description: "Demo Existing Structure", spec: "", thickness: "", material: "", quantity: 1, unit: "Lump Sum", unitPrice: 45000, extendedPrice: 45000 },
  ],
  sections: [{ name: "Demolition", total: 70000 }],
  totals: { baseTotal: 1445601.29, tax: null, freight: null, grandTotal: null },
  inclusions: [],
  exclusions: ["Police details"],
  paymentTerms: "Invoices are due upon receipt",
  notes: [],
};

const config = testConfig({ ANTHROPIC_API_KEY: "sk-ant-test" });
const input = { pdf: Buffer.from("%PDF-1.7"), fileName: "daw.pdf", context: "Job: 40 Oak St" };

describe("claudeExtractor", () => {
  it("streams with room for long bids and returns the parsed bid", async () => {
    let sent: any;
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      sent = JSON.parse(String(init.body));
      return sse(JSON.stringify(answer), "end_turn");
    }) as unknown as typeof fetch;

    const x = await claudeExtractor(config, { fetch: fakeFetch })(input, new AbortController().signal);
    expect(sent.stream).toBe(true);
    expect(sent.max_tokens).toBe(EXTRACTION_MAX_TOKENS);
    expect(sent.fallbacks).toBe("default");
    expect(sent.output_config.format.type).toBe("json_schema");
    expect(x.vendor.licenseNumber).toBeNull();
    expect(x.lines[0].section).toBe("Demolition");
    expect(x.sections).toEqual([{ name: "Demolition", total: 70000 }]);
  });

  it("reports a cut-off answer plainly instead of failing to parse it", async () => {
    // What happened with the DAW proposal: the answer stopped mid-string.
    const cut = JSON.stringify(answer).slice(0, 200);
    const fakeFetch = (async () => sse(cut, "max_tokens")) as unknown as typeof fetch;
    const run = claudeExtractor(config, { fetch: fakeFetch })(input, new AbortController().signal);
    await expect(run).rejects.toBeInstanceOf(PermanentTaskError);
    await expect(claudeExtractor(config, { fetch: fakeFetch })(input, new AbortController().signal)).rejects.toThrow(/too long to read/);
  });

  it("treats a refusal as final", async () => {
    const fakeFetch = (async () => sse("", "refusal")) as unknown as typeof fetch;
    await expect(claudeExtractor(config, { fetch: fakeFetch })(input, new AbortController().signal)).rejects.toThrow(/declined/);
  });
});
