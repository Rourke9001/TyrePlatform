import { describe, expect, it } from "vitest";

import { cssRules, declarations } from "../test/cssRules";
import { BRAND_SLOT } from "./tokens";

const sheets = import.meta.glob<string>("/src/**/*.css", {
  query: "?raw",
  import: "default",
  eager: true,
});

const sources = import.meta.glob<string>(
  ["/src/**/*.{ts,tsx}", "!/src/**/*.test.{ts,tsx}", "!/src/test/**"],
  { query: "?raw", import: "default", eager: true },
);

const BRAND_ALLOWED: Record<string, Record<string, string[]>> = {
  "/src/capture/capture.css": {
    ".cap-primary": ["background", "color"],
    ".cap-primary:active": ["background"],
  },
  "/src/ui/AppShell.css": {
    '.tr-nav[aria-current="page"]::before': ["background"],
    ".tr-shell__top": ["background", "color"],
  },
  "/src/ui/BrandMark.css": {
    ".tr-brandmark__tile": ["background", "color"],
    ".tr-brandmark__tile--on-brand": ["box-shadow"],
  },
  "/src/ui/Button.css": {
    ".tr-btn--primary": ["background", "color"],
    ".tr-btn--primary:hover:not(:disabled)": ["background"],
    ".tr-btn--primary:active:not(:disabled)": ["background"],
  },
  "/src/ui/DriverShell.css": {
    ".tr-driver__bar": ["background", "color"],
    ".tr-driver__back": ["background", "color"],
    ".tr-driver__back:hover": ["background"],
  },
  "/src/ui/IconButton.css": {
    ".tr-iconbtn--on-brand": ["color"],
    ".tr-iconbtn--on-brand:hover:not(:disabled)": ["background"],
    ".tr-iconbtn--on-brand:disabled": ["color"],
  },
  "/src/ui/Keypad.css": {
    ".tr-key--go": ["background", "color"],
    ".tr-key--go:active:not(:disabled)": ["background"],
  },
};

type Files = Record<string, string>;

const show = (file: string, selector: string, property: string) =>
  `${file}: ${selector} { ${property} }`;

const ALLOWED = new Set(
  Object.entries(BRAND_ALLOWED).flatMap(([file, rules]) =>
    Object.entries(rules).flatMap(([selector, properties]) =>
      properties.map((property) => show(file, selector, property)),
    ),
  ),
);

const names = (slot: readonly string[]) => `(?:${slot.map((n) => `--${n}`).join("|")})`;
const BRAND = names(BRAND_SLOT);
const BRAND_READ = new RegExp(String.raw`var\(\s*${BRAND}\s*[,)]`);
const BRAND_LITERAL = new RegExp(String.raw`["'\`]${BRAND}["'\`]`);
const BRAND_FILL_READ = new RegExp(
  String.raw`var\(\s*${names(BRAND_SLOT.filter((n) => !n.startsWith("on-")))}\s*[,)]`,
);

const BRAND_WRITERS = new Set(["/src/theme/tokens.ts"]);

function brandReads(css: Files) {
  return Object.entries(css).flatMap(([file, text]) =>
    cssRules(text).flatMap((rule) =>
      declarations(rule.body)
        .filter((d) => BRAND_READ.test(d.value))
        .flatMap((d) => rule.selectors.map((selector) => ({ file, selector, ...d }))),
    ),
  );
}

function outsideChrome(css: Files): string[] {
  return brandReads(css)
    .map((r) => show(r.file, r.selector, r.property))
    .filter((read) => !ALLOWED.has(read));
}

function brandText(css: Files): string[] {
  return brandReads(css)
    .filter((r) => r.property === "color" && BRAND_FILL_READ.test(r.value))
    .map((r) => show(r.file, r.selector, r.property));
}

function writersAndInlineReads(css: Files, source: Files): string[] {
  const slot = new Set(BRAND_SLOT.map((n) => `--${n}`));
  const inCss = Object.entries(css).flatMap(([file, text]) =>
    cssRules(text).flatMap((rule) =>
      declarations(rule.body)
        .filter((d) => slot.has(d.property))
        .map((d) => show(file, rule.selectors.join(", "), d.property)),
    ),
  );
  const inSource = Object.entries(source)
    .filter(
      ([file, text]) =>
        !BRAND_WRITERS.has(file) && (BRAND_LITERAL.test(text) || BRAND_READ.test(text)),
    )
    .map(([file]) => file);
  return [...inCss, ...inSource];
}

describe("the tenant brand stays in chrome (U53)", () => {
  it("sees the stylesheets and the chrome rules in them", () => {
    expect(Object.keys(sheets).length).toBeGreaterThanOrEqual(6);
    const selectors = brandReads(sheets).map((r) => r.selector);
    expect(selectors).toContain(".tr-brandmark__tile");
    expect(selectors).toContain(".cap-primary");
    expect(Object.keys(sources)).toContain("/src/theme/tokens.ts");
    expect(sources["/src/theme/ThemeProvider.tsx"]).toContain("brandVars(");
  });

  it("colours no in-content text, outline or ring with the brand", () => {
    expect(outsideChrome(sheets)).toEqual([]);
  });

  it("sets no text in a brand colour", () => {
    expect(brandText(sheets)).toEqual([]);
  });

  it("writes the brand tokens only through themeCss and ThemeProvider", () => {
    expect(writersAndInlineReads(sheets, sources)).toEqual([]);
  });
});

describe("the brand checks catch each planted read", () => {
  const capture = "/src/capture/capture.css";
  const elsewhere = "/src/fleet/fleet.css";

  it.each<[string, Files]>([
    [
      "(a) an allowed rule's other property",
      { [capture]: ".cap-primary { outline-color: var(--brand); }" },
    ],
    [
      "(a) an allowed selector in another file",
      { [elsewhere]: ".cap-primary { background: var(--brand); }" },
    ],
    [
      "(b) a rule in @media",
      { [elsewhere]: "@media (min-width: 640px) { .x { color: var(--brand); } }" },
    ],
    [
      "(b) a rule in @supports",
      { [elsewhere]: "@supports (display: grid) { .x { border-color: var(--brand); } }" },
    ],
    [
      "(b) a nested rule",
      {
        [capture]:
          ".cap-primary { background: var(--brand); .x { outline: 2px solid var(--brand); } }",
      },
    ],
    [
      "(b) a parent's own read before a nested rule",
      { [elsewhere]: ".x { border-color: var(--brand); .y { margin: 0; } }" },
    ],
    ["(e) a read with a fallback", { [elsewhere]: ".x { background: var(--brand, #000); }" }],
    ["(e) a read with spaces", { [elsewhere]: ".x { background: var( --brand ); }" }],
    ["(e) an alias in an allowed rule", { [capture]: ".cap-primary { --accent: var(--brand); }" }],
    ["(e) an alias elsewhere", { [elsewhere]: ".x { --accent: var(--on-brand); }" }],
  ])("%s", (_, css) => {
    expect(outsideChrome(css)).not.toEqual([]);
  });

  it.each(BRAND_SLOT)("(d) a read of --%s", (name) => {
    expect(outsideChrome({ [elsewhere]: `.x { fill: var(--${name}); }` })).not.toEqual([]);
  });

  it.each(["brand", "brand-hover", "brand-pressed"])("text in --%s on an allowed rule", (name) => {
    expect(brandText({ [capture]: `.cap-primary { color: var(--${name}); }` })).not.toEqual([]);
  });

  it.each<[string, Files, Files]>([
    ["a stylesheet that sets the brand", { [elsewhere]: ".x { --brand: #e2202a; }" }, {}],
    [
      "(c) a component that reads the brand inline",
      {},
      { "/src/fleet/Badge.tsx": 'const style = { color: "var(--brand)" };' },
    ],
    [
      "(c) a read with a fallback inline",
      {},
      { "/src/fleet/Badge.tsx": "const c = `var(--brand-hover, red)`;" },
    ],
    [
      "a component that sets the brand",
      {},
      { "/src/fleet/Badge.tsx": 'el.style.setProperty("--on-brand", c);' },
    ],
  ])("%s", (_, css, source) => {
    expect(writersAndInlineReads(css, source)).not.toEqual([]);
  });
});
