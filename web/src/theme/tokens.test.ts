import { describe, expect, it } from "vitest";

import { declarations } from "../test/cssRules";
import { contrastRatio, deriveBrandTheme } from "./derive";
import fontsCss from "./fonts.css?raw";
import {
  BRAND_SLOT,
  PLATFORM_BRAND,
  brandVars,
  themeCss,
  themes,
  treadBandStep,
  treadFont,
  treadType,
  type ColorToken,
  type ThemeName,
} from "./tokens";

const THEME_NAMES: ThemeName[] = ["light", "dark"];

const DATA_RAMP: ColorToken[] = ["data-1", "data-2", "data-3", "data-4", "data-5"];

describe("the data ramp", () => {
  it("clears 2:1 at the light end and darkens at every step, in both themes", () => {
    for (const theme of THEME_NAMES) {
      const ratios = DATA_RAMP.map((name) =>
        contrastRatio(themes[theme][name], themes[theme].surface),
      );
      expect(ratios[0], `${theme} data-1 on surface`).toBeGreaterThanOrEqual(2);
      for (let i = 1; i < ratios.length; i++) {
        expect(ratios[i], `${theme} data-${i + 1}`).toBeGreaterThan(ratios[i - 1]);
      }
    }
  });

  it("each data step clears at least 1.2 times the previous step's contrast on surface, in both themes", () => {
    const close: string[] = [];
    for (const theme of THEME_NAMES) {
      const ratios = DATA_RAMP.map((name) =>
        contrastRatio(themes[theme][name], themes[theme].surface),
      );
      for (let i = 1; i < ratios.length; i++) {
        const step = ratios[i] / ratios[i - 1];
        if (step < 1.2) close.push(`${theme} data-${i + 1} is ${step.toFixed(3)} times data-${i}`);
      }
    }
    expect(close).toEqual([]);
  });

  it("maps any band count onto the ramp with the ends pinned", () => {
    expect(treadBandStep(1, 5)).toBe(1);
    expect(treadBandStep(3, 5)).toBe(3);
    expect(treadBandStep(5, 5)).toBe(5);
    expect(treadBandStep(1, 3)).toBe(1);
    expect(treadBandStep(2, 3)).toBe(3);
    expect(treadBandStep(3, 3)).toBe(5);
    expect(treadBandStep(1, 1)).toBe(1);
    expect(treadBandStep(7, 7)).toBe(5);
    expect(treadBandStep(9, 7)).toBe(5);
  });
});

describe("the interactive colour", () => {
  it("clears 4.5:1 on the surface and on surface-muted, in both themes", () => {
    for (const theme of THEME_NAMES) {
      const t = themes[theme];
      expect(contrastRatio(t.interactive, t.surface), theme).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(t.interactive, t["surface-muted"]), theme).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("never follows the tenant's brand and never repeats an alarm hue", () => {
    for (const brand of ["#E2202A", "#c0361c", "#F2C744", "#7A2E8D", "#1F7A5A", PLATFORM_BRAND]) {
      expect(brandVars(deriveBrandTheme(brand))).not.toHaveProperty("--interactive");
    }
    const alarms: ColorToken[] = [
      "ok",
      "ok-text",
      "warn",
      "warn-text",
      "critical",
      "critical-text",
    ];
    for (const theme of THEME_NAMES) {
      const hues = alarms.map((name) => themes[theme][name].toLowerCase());
      expect(hues, theme).not.toContain(themes[theme].interactive.toLowerCase());
    }
  });
});

function themeBlocksBySelector(): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of themeCss().matchAll(/([^{}]+)\{([^{}]*)\}/g)) out.set(m[1].trim(), m[2]);
  return out;
}

function declares(block: string | undefined, name: string): boolean {
  return new RegExp(`(?:^|;)\\s*--${name}\\s*:`).test(block ?? "");
}

function namesIn(css: string): string[] {
  return [...css.matchAll(/(?:^|[;{\s])--([\w-]+)\s*:/g)].map((m) => m[1]);
}

const LIGHT = ':root,[data-theme="light"]';
const DARK = ':root[data-theme="dark"],[data-theme="dark"]';

describe("Tread's colours", () => {
  it("every text pair clears its ratio in both themes", () => {
    const pairs: [ColorToken, ColorToken, number][] = [
      ["ink", "surface", 7],
      ["ink", "surface-muted", 7],
      ["ink", "canvas", 7],
      ["ink-secondary", "surface", 4.5],
      ["ink-secondary", "surface-muted", 4.5],
      ["ink-muted", "surface", 4.5],
      ["ink-muted", "surface-muted", 4.5],
      ["on-ok", "ok", 4.5],
      ["on-warn", "warn", 4.5],
      ["on-critical", "critical", 4.5],
      ["on-interactive", "interactive", 4.5],
      ["on-inverse", "surface-inverse", 4.5],
      ["ok-text", "surface", 4.5],
      ["warn-text", "surface", 4.5],
      ["critical-text", "surface", 4.5],
      ["line-strong", "surface", 3],
      ["interactive", "surface", 3],
    ];
    const short: string[] = [];
    for (const theme of THEME_NAMES) {
      for (const [fg, bg, min] of pairs) {
        const ratio = contrastRatio(themes[theme][fg], themes[theme][bg]);
        if (ratio < min)
          short.push(`${theme}: ${fg} on ${bg} is ${ratio.toFixed(2)}, needs ${min}`);
      }
    }
    expect(short).toEqual([]);
  });

  it("ok and critical fills differ in lightness", () => {
    for (const theme of THEME_NAMES) {
      expect(contrastRatio(themes[theme].ok, themes[theme].critical), theme).toBeGreaterThanOrEqual(
        3,
      );
    }
  });

  it("holds the platform brand's derivation in the brand slot", () => {
    const t = deriveBrandTheme(PLATFORM_BRAND);
    for (const theme of THEME_NAMES) {
      expect(themes[theme].brand).toBe(t.brand);
      expect(themes[theme]["brand-hover"]).toBe(t.brandHover);
      expect(themes[theme]["brand-pressed"]).toBe(t.brandPressed);
      expect(themes[theme]["on-brand"]).toBe(t.onBrand);
    }
  });
});

describe("themeCss", () => {
  it('emits a [data-theme="light"] block', () => {
    expect([...themeBlocksBySelector().keys()]).toContain(LIGHT);
  });

  it("names each theme block's color-scheme", () => {
    expect(themeBlocksBySelector().get(LIGHT)).toMatch(
      /(?:^|;)\s*color-scheme\s*:\s*light\s*(?:;|$)/,
    );
    expect(themeBlocksBySelector().get(DARK)).toMatch(
      /(?:^|;)\s*color-scheme\s*:\s*dark\s*(?:;|$)/,
    );
  });

  it("declares the brand slot on :root alone, so no theme block hides a tenant's colour", () => {
    for (const block of [LIGHT, DARK]) {
      expect(
        BRAND_SLOT.filter((name) => declares(themeBlocksBySelector().get(block), name)),
        block,
      ).toEqual([]);
    }
    expect(namesIn(themeBlocksBySelector().get(":root") ?? "").sort()).toEqual(
      [...BRAND_SLOT].sort(),
    );
    expect(themeBlocksBySelector().get(":root")).toContain(`--brand:${PLATFORM_BRAND}`);
  });

  it("writes every other colour's own value in each theme block", () => {
    for (const [block, theme] of [
      [LIGHT, "light"],
      [DARK, "dark"],
    ] as const) {
      const declared = declarations(themeBlocksBySelector().get(block) ?? "");
      for (const name of Object.keys(themes[theme]) as ColorToken[]) {
        if (BRAND_SLOT.includes(name)) continue;
        expect(declared, `${theme} ${name}`).toContainEqual({
          property: `--${name}`,
          value: themes[theme][name],
        });
      }
    }
  });

  it("puts each shadow in both theme blocks", () => {
    for (const name of ["shadow-raised", "shadow-overlay", "shadow-sheet"]) {
      expect(declares(themeBlocksBySelector().get(LIGHT), name), name).toBe(true);
      expect(declares(themeBlocksBySelector().get(DARK), name), name).toBe(true);
    }
  });

  it("holds the glove target at 56px and the keypad key at 64px", () => {
    expect(themeBlocksBySelector().get(LIGHT)).toContain("--target-glove:56px");
    expect(themeBlocksBySelector().get(LIGHT)).toContain("--target-key:64px");
  });
});

const sheets = import.meta.glob<string>("/src/**/*.css", {
  query: "?raw",
  import: "default",
  eager: true,
});

const sources = import.meta.glob<string>(
  ["/src/**/*.{ts,tsx}", "!/src/**/*.test.{ts,tsx}", "!/src/test/**"],
  { query: "?raw", import: "default", eager: true },
);

function undeclared(files: Record<string, string>): string[] {
  const own = Object.values(files).flatMap((text) => [
    ...namesIn(text),
    ...[...text.matchAll(/["']--([\w-]+)["']\s*:/g)].map((m) => m[1]),
  ]);
  const declared = new Set([...namesIn(themeCss()), ...own]);
  return Object.entries(files).flatMap(([file, text]) =>
    [...text.matchAll(/var\(\s*--([\w-]+)(\$\{)?/g)]
      .filter(([, name, built]) =>
        built ? ![...declared].some((d) => d.startsWith(name)) : !declared.has(name),
      )
      .map(([, name]) => `${file}: --${name}`),
  );
}

describe("a custom property that the app reads", () => {
  it("is declared by the theme or beside its use", () => {
    expect(Object.keys(sheets)).toContain("/src/capture/capture.css");
    expect(Object.keys(sources)).toContain("/src/ui/BandChart.tsx");
    expect(undeclared({ ...sheets, ...sources })).toEqual([]);
  });

  it.each([
    ["a sheet", ".x { color: var(--inkk); }", "inkk"],
    ["a fallback", ".x { color: var(--ink, var(--gone)); }", "gone"],
    ["a line break in a sheet", ".x { color: var(\n  --gone\n); }", "gone"],
    ["a string in a component", 'const fill = "var(--gone)";', "gone"],
    ["a name a component builds", "const fill = `var(--gone-${step})`;", "gone-"],
  ])("is refused when nothing declares it, in %s", (_, text, name) => {
    expect(undeclared({ "/src/x": text })).toEqual([`/src/x: --${name}`]);
  });
});

describe("brandVars", () => {
  it("brandVars returns exactly four properties", () => {
    const t = deriveBrandTheme("#c4271b");
    expect(brandVars(t)).toEqual({
      "--brand": t.brand,
      "--brand-hover": t.brandHover,
      "--brand-pressed": t.brandPressed,
      "--on-brand": t.onBrand,
    });
  });
});

describe("treadFont", () => {
  const shipped = new Set(Object.keys(import.meta.glob("./fonts/*.woff2")));
  const faces = [...fontsCss.matchAll(/@font-face\s*\{([^}]*)\}/g)].map((m) => m[1]);
  const read = (face: string, property: string) =>
    new RegExp(String.raw`${property}:\s*([^;]+);`).exec(face)?.[1].trim();

  it("each weight has a shipped font file", () => {
    expect(faces).toHaveLength(6);
    const wanted = new Set(
      Object.values(treadType).map((spec) => {
        const family = treadFont[spec.family].split(",")[0];
        return `${family} ${String(spec.weight)}`;
      }),
    );
    const declared = new Set(
      faces.map((face) => `${read(face, "font-family") ?? ""} ${read(face, "font-weight") ?? ""}`),
    );
    expect(declared).toEqual(wanted);
    for (const face of faces) {
      expect(read(face, "font-display")).toBe("swap");
      expect(read(face, "font-style")).toBe("normal");
      const url = /url\("([^"]+)"\) format\("woff2"\)/.exec(face)?.[1];
      expect(url && shipped.has(url), `${url ?? "no url"} is a file in src/theme/fonts`).toBe(true);
    }
  });
});
