import { describe, expect, it } from "vitest";
import { contrastRatio, deriveBrandTheme } from "./derive";
import { PLATFORM_BRAND, themes } from "./tokens";

const AA = 4.5;

describe("contrastRatio", () => {
  it("is 21:1 for black on white", () => {
    expect(contrastRatio("#FFFFFF", "#000000")).toBeCloseTo(21, 1);
  });

  it("is symmetric", () => {
    expect(contrastRatio("#14586E", "#FFFFFF")).toBeCloseTo(contrastRatio("#FFFFFF", "#14586E"), 5);
  });
});

describe("deriveBrandTheme", () => {
  it("keeps the default brand and puts white on it", () => {
    const t = deriveBrandTheme(PLATFORM_BRAND);
    expect(t.brand).toBe(PLATFORM_BRAND);
    expect(t.onBrand).toBe("#ffffff");
    expect(contrastRatio(t.onBrand, t.brand)).toBeGreaterThanOrEqual(AA);
  });

  it("puts ink on a light brand", () => {
    const t = deriveBrandTheme("#F2C744");
    expect(t.onBrand).toBe(themes.light.ink);
    expect(contrastRatio(t.onBrand, t.brand)).toBeGreaterThanOrEqual(AA);
  });

  it("adjusts a mid-tone brand until AA holds", () => {
    expect(contrastRatio("#7a7a7a", themes.light.surface)).toBeLessThan(AA);
    expect(contrastRatio("#7a7a7a", themes.light.ink)).toBeLessThan(AA);
    const t = deriveBrandTheme("#7a7a7a");
    expect(t.brand).not.toBe("#7a7a7a");
    expect(contrastRatio(t.onBrand, t.brand)).toBeGreaterThanOrEqual(AA);
  });

  it("darkens hover and pressed for a mid or light brand", () => {
    const t = deriveBrandTheme("#14586E");
    const lum = (hex: string) => contrastRatio(hex, "#000000");
    expect(t.brandHover).not.toBe(t.brand);
    expect(t.brandPressed).not.toBe(t.brandHover);
    expect(lum(t.brandHover)).toBeLessThan(lum(t.brand));
    expect(lum(t.brandPressed)).toBeLessThan(lum(t.brandHover));
  });

  it("lightens hover and pressed for a near-black brand", () => {
    const t = deriveBrandTheme("#0A0A0C");
    const lum = (hex: string) => contrastRatio(hex, "#000000");
    expect(t.onBrand).toBe("#ffffff");
    expect(lum(t.brandHover)).toBeGreaterThan(lum(t.brand));
    expect(lum(t.brandPressed)).toBeGreaterThan(lum(t.brandHover));
  });

  it("falls back to the default brand on malformed input", () => {
    for (const bad of ["", "red", "#GGGGGG", "#14586", "rgb(1,2,3)"]) {
      expect(deriveBrandTheme(bad)).toEqual(deriveBrandTheme(PLATFORM_BRAND));
    }
  });

  it("accepts shorthand and uppercase hex", () => {
    expect(deriveBrandTheme("#FA0").brand).toBe(deriveBrandTheme("#ffaa00").brand);
  });

  it("pins outputs for seven inputs", () => {
    const pins: [string, string, string, string, string][] = [
      ["#14586e", "#14586e", "#145064", "#13495b", "#ffffff"],
      ["#c4271b", "#c4271b", "#af251b", "#9d231a", "#ffffff"],
      ["#f2ab00", "#f2ab00", "#d79903", "#c18a05", "#111417"],
      ["#000000", "#000000", "#242424", "#424242", "#ffffff"],
      ["#ffffff", "#ffffff", "#e2e3e3", "#cbcbcc", "#111417"],
      ["#7f7f7f", "#7f7f7f", "#727273", "#676768", "#111417"],
      ["not-a-colour", "#14586e", "#145064", "#13495b", "#ffffff"],
    ];
    for (const [input, ...expected] of pins) {
      const t = deriveBrandTheme(input);
      expect([t.brand, t.brandHover, t.brandPressed, t.onBrand], input).toEqual(expected);
    }
  });
});
