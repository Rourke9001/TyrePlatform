import { describe, expect, it } from "vitest";

import { formatTreadAge } from "./treadAge";

describe("formatTreadAge", () => {
  it("words a day count", () => {
    expect(formatTreadAge(0)).toBe("today");
    expect(formatTreadAge(1)).toBe("1 day ago");
    expect(formatTreadAge(2)).toBe("2 days ago");
    expect(formatTreadAge(1234)).toBe("1,234 days ago");
  });
  it("reads a negative count as today", () => {
    expect(formatTreadAge(-1)).toBe("today");
  });
});
