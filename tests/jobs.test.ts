import { describe, it, expect } from "vitest";
import { townOf, NO_TOWN } from "../src/shared/jobs";

describe("townOf", () => {
  it("uses the town JobTread records", () => {
    // JobTread files #43's address "108 S Worcester St Norton , Massachusetts" under Norton.
    expect(townOf({ city: "Norton", address: "108 S Worcester St Norton , Massachusetts" })).toBe("Norton");
  });

  it("falls back to the address before the first sync fills the town in", () => {
    expect(townOf({ city: null, address: "46 Second Lane, Chelmsford, MA 01824" })).toBe("Chelmsford");
    expect(townOf({ city: "", address: "1501 Osgood Street, North Andover, MA" })).toBe("North Andover");
  });

  it("groups jobs with no usable town together", () => {
    expect(townOf({ city: null, address: null })).toBe(NO_TOWN);
    expect(townOf({ city: null, address: "108 S Worcester St Norton , Massachusetts" })).toBe(NO_TOWN);
  });
});
