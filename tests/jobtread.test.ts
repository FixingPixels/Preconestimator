import { describe, it, expect } from "vitest";
import { paveQuery, testJobTread } from "../src/server/integrations/jobtread";
import { testConfig } from "./helpers";

describe("JobTread client", () => {
  it("sends the grant key inside query.$", async () => {
    let sent: any;
    const fakeFetch = (async (_url: string, init: RequestInit) => {
      sent = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ organization: { id: "22PfTbVLVETa", name: "Larkin Builder's LLC" } }));
    }) as typeof fetch;
    const c = testConfig({ JOBTREAD_GRANT_KEY: "grant-123" });
    const out = await testJobTread(c, fakeFetch);
    expect(out).toEqual({ organization: "Larkin Builder's LLC" });
    expect(sent.query.$).toEqual({ grantKey: "grant-123" });
    expect(sent.query.organization.$).toEqual({ id: "22PfTbVLVETa" });
  });

  it("refuses to run without a grant key", async () => {
    await expect(paveQuery(testConfig(), {})).rejects.toThrow(/not configured/);
  });
});
