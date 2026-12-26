import { describe, expect, it } from "vitest";

import { bandBlend, bandFallback, bandFill } from "./bandFill";

const ordinals = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

describe("bandFill", () => {
  it("gives five or fewer bands the ramp's stops", () => {
    expect(ordinals(5).map((k) => bandFill(k, 5))).toEqual([
      "var(--data-1)",
      "var(--data-2)",
      "var(--data-3)",
      "var(--data-4)",
      "var(--data-5)",
    ]);
    expect(ordinals(3).map((k) => bandFill(k, 3))).toEqual([
      "var(--data-1)",
      "var(--data-3)",
      "var(--data-5)",
    ]);
  });

  it("gives every band above five its own fill, in ramp order", () => {
    const fills = ordinals(7).map((k) => bandFill(k, 7));
    expect(new Set(fills).size).toBe(7);
    expect(fills[0]).toBe("var(--data-1)");
    expect(fills[1]).toBe("color-mix(in oklab, var(--data-1) 33.3%, var(--data-2))");
    expect(fills[3]).toBe("var(--data-3)");
    expect(fills[6]).toBe("var(--data-5)");
  });

  it("stays distinct and monotone at twelve bands", () => {
    const places = ordinals(12).map((k) => {
      const { lower, weight } = bandBlend(k, 12);
      return lower + weight;
    });
    places.slice(1).forEach((place, i) => {
      expect(place).toBeGreaterThan(places[i]);
    });
    expect(new Set(ordinals(12).map((k) => bandFill(k, 12))).size).toBe(12);
  });

  it("falls back to the nearest stop for every band", () => {
    expect(ordinals(7).map((k) => bandFallback(k, 7))).toEqual([
      "var(--data-1)",
      "var(--data-2)",
      "var(--data-2)",
      "var(--data-3)",
      "var(--data-4)",
      "var(--data-4)",
      "var(--data-5)",
    ]);
  });
});
