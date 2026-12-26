import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

const budget = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "../bundle-budget.json"), "utf8"),
) as Record<string, { ceiling: number; reason: string }>;

describe("the bundle budget", () => {
  it.each(["entryClosureGzipBytes", "entryCssGzipBytes", "entryFontBytes"])(
    "each ceiling has a dated figure and a reason, and is that figure plus 10%, rounded down: %s",
    (key) => {
      const entry = budget[key];
      const match = /^(\d+) on \d{1,2} [A-Z][a-z]{2} \d{4} plus 10%: \S/.exec(entry?.reason ?? "");
      expect(match, key).not.toBeNull();
      expect(entry?.ceiling, key).toBe(Math.floor((Number(match?.[1]) * 11) / 10));
    },
  );
});
