import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

// U200: a ceiling is its measured figure plus 10%, rounded down, so none is
// more than 10% above the figure its reason names (capture bundle ceilings
// design, 2026-11-12). The rule is a control here, not a convention.
const budget = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "../bundle-budget.json"), "utf8"),
) as Record<string, { ceiling: number; reason: string }>;

describe("the bundle budget", () => {
  it.each(["entryClosureGzipBytes", "entryCssGzipBytes", "entryFontBytes"])(
    "each ceiling is its reason's figure plus 10%, rounded down (U200): %s",
    (key) => {
      const entry = budget[key];
      const match = /^(\d+) on \d{1,2} [A-Z][a-z]{2} \d{4} plus 10% \(U200\)/.exec(
        entry?.reason ?? "",
      );
      expect(match, key).not.toBeNull();
      // Integer arithmetic, so no float rounding decides the floor.
      expect(entry?.ceiling, key).toBe(Math.floor((Number(match?.[1]) * 11) / 10));
    },
  );
});
