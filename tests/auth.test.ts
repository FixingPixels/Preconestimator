import { describe, it, expect } from "vitest";
import { isAllowedAccount } from "../src/server/auth/google";

const domain = "larkinbuilders.com";

describe("isAllowedAccount", () => {
  it("accepts a verified company Workspace account", () => {
    expect(isAllowedAccount({ email: "Chris@LarkinBuilders.com", email_verified: true, hd: "larkinbuilders.com" }, domain)).toBe(true);
  });

  it.each([
    ["personal Gmail", { email: "someone@gmail.com", email_verified: true }],
    ["unverified", { email: "x@larkinbuilders.com", email_verified: false, hd: "larkinbuilders.com" }],
    ["no hosted domain claim", { email: "x@larkinbuilders.com", email_verified: true }],
    ["other Workspace domain", { email: "x@larkinbuilders.com.evil.io", email_verified: true, hd: "evil.io" }],
    ["hd matches but address doesn't", { email: "x@other.com", email_verified: true, hd: "larkinbuilders.com" }],
  ])("refuses %s", (_label, claims) => {
    expect(isAllowedAccount(claims, domain)).toBe(false);
  });
});
