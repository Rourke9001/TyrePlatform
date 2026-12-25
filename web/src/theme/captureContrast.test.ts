import { describe, expect, it } from "vitest";

import { cssRules, declarations } from "../test/cssRules";
import { contrastRatio } from "./derive";
import { themes, type ColorToken, type ThemeName } from "./tokens";

const sheets = import.meta.glob<string>(
  [
    "/src/capture/**/*.css",
    "/src/driver/**/*.css",
    "/src/shell/shell.css",
    "/src/auth/auth.css",
    "/src/ui/base.css",
    "/src/ui/DriverShell.css",
    "/src/ui/AxleDiagram.css",
    "/src/ui/Banner.css",
    "/src/ui/BrandMark.css",
    "/src/ui/Button.css",
    "/src/ui/Card.css",
    "/src/ui/Checkbox.css",
    "/src/ui/ChoiceChips.css",
    "/src/ui/DamageNote.css",
    "/src/ui/Icon.css",
    "/src/ui/Keypad.css",
    "/src/ui/PhotoCapture.css",
    "/src/ui/ListRow.css",
    "/src/ui/Sheet.css",
    "/src/ui/TextArea.css",
    "/src/ui/TextInput.css",
    "/src/ui/TreadReadings.css",
    "/src/ui/TyreTile.css",
  ],
  { query: "?raw", import: "default", eager: true },
);

const NOT_READ: Record<string, string> = {
  "/src/ui/AppShell.css": "a manager's shell; Chrome.tsx gives a driver DriverShell",
  "/src/theme/fonts.css": "font faces, no colour",
};

const sources = import.meta.glob<string>(["/src/**/*.{ts,tsx}", "!**/*.test.*", "!/src/test/**"], {
  query: "?raw",
  import: "default",
  eager: true,
});

function resolveSpecifier(from: string, spec: string): string | undefined {
  const parts = from.split("/").slice(0, -1);
  for (const part of spec.replace(/\?.*$/, "").split("/")) {
    if (part === "..") parts.pop();
    else if (part !== ".") parts.push(part);
  }
  const path = parts.join("/");
  if (path.endsWith(".css")) return path;
  return [".ts", ".tsx", "/index.ts", "/index.tsx"]
    .map((ext) => path + ext)
    .find((p) => p in sources);
}

function driverSheets(): string[] {
  const queue = Object.keys(sources).filter((f) =>
    /^\/src\/(?:(?:capture|driver|shell|auth)\/|(?:main|App|routes)\.tsx$)/.test(f),
  );
  const seen = new Set<string>();
  const found = new Set<string>();
  while (queue.length > 0) {
    const file = queue.pop() ?? "";
    if (seen.has(file)) continue;
    seen.add(file);
    for (const m of (sources[file] ?? "").matchAll(
      /^\s*import\s+(?!type\b)(?:[^;]*?\sfrom\s+)?["'](\.[^"']+)["']/gm,
    )) {
      const target = resolveSpecifier(file, m[1]);
      if (!target) continue;
      if (target.endsWith(".css")) found.add(target);
      else queue.push(target);
    }
  }
  return [...found].sort();
}

const DEV_ONLY = [".dev-bar", ".shell-tenant"];

const devOnly = (selectors: string[]) =>
  selectors.every((s) => DEV_ONLY.some((prefix) => s.startsWith(prefix)));

const THEME_NAMES: ThemeName[] = ["light", "dark"];

const GROUNDS: ColorToken[] = [
  "canvas",
  "surface",
  "surface-muted",
  "warn-soft",
  "critical-soft",
  "interactive-soft",
  "info-soft",
];

const TEXT: ColorToken[] = [
  "ink",
  "ink-secondary",
  "critical-text",
  "interactive",
  "interactive-hover",
];

const ON_FILL: [ColorToken, ColorToken, number][] = [
  ["surface", "ink-secondary", 7],
  ["ok", "on-ok", 7],
  ["on-ok", "ok", 7],
  ["on-warn", "warn", 7],
  ["on-critical", "critical", 7],
  ["on-interactive", "interactive", 7],
  ["on-interactive", "interactive-hover", 7],
  ["on-inverse", "surface-inverse", 7],
  ["on-brand", "brand", 4.5],
  ["on-brand", "brand-hover", 4.5],
  ["on-brand", "brand-pressed", 4.5],
];

const MARKS: ColorToken[] = [
  "ok-text",
  "warn-text",
  "critical-text",
  "critical",
  "unmeasured",
  "interactive",
  "ink-muted",
  "ink",
];

const EDGES: ColorToken[] = ["line", "line-strong"];

const SCRIM: ColorToken = "scrim";

const FILLS = ON_FILL.map(([, fill]) => fill);

const isBackground = (property: string) =>
  property === "background" || property === "background-color";

const isMark = (property: string) => /^(?:border|outline|box-shadow)/.test(property);

function tokensIn(value: string): ColorToken[] {
  return [...value.matchAll(/var\(\s*--([a-z0-9-]+)/g)]
    .map((m) => m[1])
    .filter((name): name is ColorToken => name in themes.light);
}

// Browsers mix color-mix(in srgb) on the gamma-encoded channels, so no linear
// conversion belongs here.
const MIX =
  /^color-mix\(\s*in srgb\s*,\s*var\(--([a-z0-9-]+)\)\s+(\d+(?:\.\d+)?)%\s*,\s*var\(--([a-z0-9-]+)\)\s*\)$/;

function mixHex(a: string, b: string, share: number): string {
  const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const [ca, cb] = [channels(a), channels(b)];
  return `#${ca
    .map((v, i) => Math.round(v * share + cb[i] * (1 - share)))
    .map((n) => n.toString(16).padStart(2, "0"))
    .join("")}`;
}

const restyled = (selector: string) =>
  selector.replace(/:(?:hover|active|focus-visible|focus)|:not\([^)]*\)/g, "");

function fillPairs(files: Record<string, string> = sheets): string[] {
  const all = Object.entries(files).flatMap(([file, css]) =>
    cssRules(css)
      .filter((rule) => !devOnly(rule.selectors))
      .map((rule) => ({ file, selectors: rule.selectors, decls: declarations(rule.body) })),
  );
  const textOf = (selector: string): ColorToken | undefined => {
    for (const wanted of [selector, restyled(selector)]) {
      for (const rule of all) {
        if (!rule.selectors.includes(wanted)) continue;
        const color = rule.decls.find((d) => d.property === "color");
        const token = color ? tokensIn(color.value)[0] : undefined;
        if (token) return token;
      }
    }
    return undefined;
  };
  const out: string[] = [];
  for (const rule of all) {
    for (const { property, value } of rule.decls) {
      if (!isBackground(property)) continue;
      const mix = MIX.exec(value);
      const [fill] = tokensIn(value);
      const pair = mix ? undefined : ON_FILL.find(([, f]) => f === fill);
      if (!mix && !pair) continue;
      for (const selector of rule.selectors) {
        const text = textOf(selector);
        const where = `${rule.file}: ${selector}`;
        if (pair) {
          if (text !== pair[0]) out.push(`${where} sets --${fill} under ${text ?? "no text"}`);
          continue;
        }
        const [, a, share, b] = mix ?? [];
        const floor = text === "on-brand" ? 4.5 : 7;
        for (const theme of THEME_NAMES) {
          const t: Record<string, string> = themes[theme];
          const ground = mixHex(t[a], t[b], Number(share) / 100);
          const ratio = text && t[a] && t[b] ? contrastRatio(t[text], ground) : 0;
          if (ratio < floor)
            out.push(`${theme}: ${where} has ${text ?? "no text"} at ${ratio.toFixed(2)}`);
        }
      }
    }
  }
  return out;
}

function unchecked(files: Record<string, string> = sheets): string[] {
  const out: string[] = [];
  for (const [file, css] of Object.entries(files)) {
    const rules = cssRules(css);
    const fillsOf = (selector: string) =>
      rules
        .filter((r) => r.selectors.includes(selector))
        .flatMap((r) => declarations(r.body))
        .filter((d) => isBackground(d.property))
        .flatMap((d) => tokensIn(d.value));
    for (const rule of rules) {
      if (devOnly(rule.selectors)) continue;
      const decls = declarations(rule.body);
      const own = [
        ...decls.filter((d) => isBackground(d.property)).flatMap((d) => tokensIn(d.value)),
        ...rule.selectors.flatMap((s) => {
          const block = s.replace(/^(\.[\w-]+?)--[\w-]+$/, "$1");
          return block === s ? [] : fillsOf(block);
        }),
      ];
      const ownText = ON_FILL.filter(([, fill]) => own.includes(fill)).map(([text]) => text);
      const solid = decls
        .filter(
          (d) =>
            (isMark(d.property) || isBackground(d.property)) && !d.value.includes("color-mix("),
        )
        .flatMap((d) => tokensIn(d.value));
      const halo =
        rule.selectors.every((s) => s.includes(":focus-visible")) ||
        solid.some((t) => MARKS.includes(t));
      const step = rule.selectors.every((s) => /^(?:from|to|\d+(?:\.\d+)?%)$/.test(s));
      for (const { property, value } of decls) {
        if (/-(?:radius|width|style)$/.test(property)) continue;
        const alpha = value.endsWith("%") ? parseFloat(value) / 100 : parseFloat(value);
        if (property === "opacity" && (step || alpha === 0)) continue;
        if ((property === "opacity" && alpha < 1) || property === "filter") {
          out.push(`${file}: ${rule.selectors.join(", ")} { ${property}: ${value} }`);
          continue;
        }
        if (isBackground(property) && MIX.test(value)) continue;
        if (/color-mix\(.*\btransparent\b/.test(value)) {
          const ring = /^(?:box-shadow|outline)/.test(property);
          for (const token of tokensIn(value).filter((t) => !ring || !solid.includes(t))) {
            out.push(
              `${file}: ${rule.selectors.join(", ")} { ${property}: see-through --${token} }`,
            );
          }
          continue;
        }
        for (const token of tokensIn(value)) {
          const allowed =
            property === "color"
              ? [...TEXT, ...ownText]
              : isBackground(property)
                ? [...GROUNDS, ...FILLS, ...EDGES, SCRIM]
                : isMark(property)
                  ? [
                      ...MARKS,
                      ...EDGES,
                      ...own,
                      ...ownText,
                      ...(halo && property === "box-shadow" ? GROUNDS : []),
                    ]
                  : property === "accent-color"
                    ? MARKS
                    : [];
          if (!allowed.includes(token)) {
            out.push(`${file}: ${rule.selectors.join(", ")} { ${property}: --${token} }`);
          }
        }
      }
    }
  }
  return out;
}

describe("capture contrast (IR-UI-005)", () => {
  it("sees the driver's stylesheets and a mark in them", () => {
    expect(Object.keys(sheets)).toEqual(
      expect.arrayContaining([
        "/src/capture/capture.css",
        "/src/shell/shell.css",
        "/src/auth/auth.css",
        "/src/ui/base.css",
        "/src/ui/DriverShell.css",
        "/src/ui/TyreTile.css",
      ]),
    );
    const belowRemoval = cssRules(sheets["/src/capture/capture.css"]).find((r) =>
      r.selectors.includes(".cap-alert--below-removal"),
    );
    expect(belowRemoval?.body).toContain("var(--critical-text)");
    const unread = cssRules(sheets["/src/ui/TyreTile.css"]).find((r) =>
      r.selectors.includes(".tr-tile--unread"),
    );
    expect(unread?.body).toContain("var(--unmeasured)");
  });

  it("reads every sheet the driver's modules import", () => {
    const reached = driverSheets();
    expect(reached).toEqual(expect.arrayContaining(["/src/ui/base.css", "/src/ui/AppShell.css"]));
    expect(reached.filter((s) => !(s in sheets) && !(s in NOT_READ))).toEqual([]);
  });

  it("puts each fill's own text on it, pressed fills included", () => {
    expect(fillPairs()).toEqual([]);
  });

  it("sets only the colours this file checks", () => {
    expect(unchecked()).toEqual([]);
  });

  it("holds text at 7:1 on every capture ground", () => {
    const short: string[] = [];
    for (const theme of THEME_NAMES) {
      for (const text of TEXT) {
        for (const ground of GROUNDS) {
          const ratio = contrastRatio(themes[theme][text], themes[theme][ground]);
          if (ratio < 7) short.push(`${theme}: ${text} on ${ground} is ${ratio.toFixed(2)}`);
        }
      }
      for (const [text, fill, floor] of ON_FILL) {
        const ratio = contrastRatio(themes[theme][text], themes[theme][fill]);
        if (ratio < floor) short.push(`${theme}: ${text} on ${fill} is ${ratio.toFixed(2)}`);
      }
    }
    expect(short).toEqual([]);
  });

  it("holds every state mark at 4.5:1 on every capture ground", () => {
    const short: string[] = [];
    for (const theme of THEME_NAMES) {
      for (const mark of MARKS) {
        for (const ground of GROUNDS) {
          const ratio = contrastRatio(themes[theme][mark], themes[theme][ground]);
          if (ratio < 4.5) short.push(`${theme}: ${mark} on ${ground} is ${ratio.toFixed(2)}`);
        }
      }
    }
    expect(short).toEqual([]);
  });

  it("holds a control's resting edge at 3:1 on every capture ground", () => {
    const short: string[] = [];
    for (const theme of THEME_NAMES) {
      for (const ground of GROUNDS) {
        const ratio = contrastRatio(themes[theme]["line-strong"], themes[theme][ground]);
        if (ratio < 3) short.push(`${theme}: line-strong on ${ground} is ${ratio.toFixed(2)}`);
      }
    }
    expect(short).toEqual([]);
  });
});

describe("the capture contrast check catches each planted case", () => {
  const planted = "/src/capture/planted.css";

  it.each([
    ["a dimmed rule", ".x { opacity: 0.6; }"],
    ["a dimmed rule in percent", ".x { opacity: 60%; }"],
    ["a filtered rule", ".x { filter: brightness(0.8); }"],
    ["a box ticked in the brand", ".x { accent-color: var(--brand); }"],
    ["a fill's text with no fill", ".x { color: var(--on-warn); }"],
    ["text in an edge colour", ".x { color: var(--line-strong); }"],
    ["text in a mark colour", ".x { color: var(--critical); }"],
    ["a mixed text colour", ".x { color: color-mix(in srgb, var(--ink) 50%, var(--surface)); }"],
    [
      "see-through text beside a solid mark",
      ".x { border-color: var(--ink); color: color-mix(in srgb, var(--ink) 60%, transparent); }",
    ],
    [
      "a see-through ring with no solid mark",
      ".x { box-shadow: 0 0 0 3px color-mix(in srgb, var(--interactive) 25%, transparent); }",
    ],
    [
      "a see-through ring whose token only text draws solid",
      ".x { color: var(--interactive); box-shadow: 0 0 0 3px color-mix(in srgb, var(--interactive) 25%, transparent); }",
    ],
    [
      "a see-through ring in a text colour",
      ".x { color: var(--ink-secondary); outline: 2px solid color-mix(in srgb, var(--ink-secondary) 50%, transparent); }",
    ],
    ["a ground-coloured ring with no mark", ".x { box-shadow: 0 0 0 2px var(--surface); }"],
    ["a colour in an animation step", "@keyframes k { from { color: var(--ink-muted); } }"],
    ["text in the scrim", ".x { color: var(--scrim); }"],
    ["a ring in the scrim", ".x { border-color: var(--scrim); }"],
    [
      "muted text on a pressed tint",
      ".x { background: var(--interactive-soft); color: var(--ink-muted); }",
    ],
    [
      "a modifier's ring with no block fill",
      ".y--m { box-shadow: inset 0 0 0 2px var(--on-brand); }",
    ],
    [
      "a modifier's ring in another fill's text",
      ".y { background: var(--ok); color: var(--on-ok); }\n.y--m { box-shadow: inset 0 0 0 2px var(--on-brand); }",
    ],
  ])("%s", (_, css) => {
    expect(unchecked({ [planted]: css })).not.toEqual([]);
  });

  it.each([
    [
      "a modifier ringing its block's fill in that fill's text",
      ".y { background: var(--brand); color: var(--on-brand); }\n.y--m { box-shadow: inset 0 0 0 2px var(--on-brand); }",
    ],
    [
      "a ground halo beside a state mark",
      ".x { border-color: var(--interactive); box-shadow: 0 0 0 2px var(--interactive-soft); }",
    ],
    ["an entrance animation's see-through first step", "@keyframes k { from { opacity: 0; } }"],
    ["a native input hidden over its drawn box", ".x input { opacity: 0; }"],
  ])("lets %s pass", (_, css) => {
    expect(unchecked({ [planted]: css })).toEqual([]);
  });

  it("lets a see-through ring echo its rule's own fill", () => {
    const css =
      ".x { background: var(--warn); color: var(--on-warn); box-shadow: 0 0 0 3px color-mix(in srgb, var(--warn) 25%, transparent); }";
    expect(unchecked({ [planted]: css })).toEqual([]);
  });

  it.each([
    ["a fill with no text of its own", ".x { background: var(--warn); }"],
    ["a fill under another fill's text", ".x { background: var(--ok); color: var(--ink); }"],
    [
      "a pressed mix under its text's floor",
      ".k { background: var(--warn); color: var(--on-warn); }\n" +
        ".k:active { background: color-mix(in srgb, var(--warn) 80%, var(--on-warn)); }",
    ],
  ])("%s", (_, css) => {
    expect(fillPairs({ [planted]: css })).not.toEqual([]);
  });
});
