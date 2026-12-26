import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import {
  LIBRARY_MARKER,
  AUTH_CHUNK,
  FIGURES,
  argumentProblem,
  authLibraryFindings,
  budgetFindings,
  closureAssets,
  entryFigures,
  lazyDriverFindings,
  loadBudget,
  verdict,
} from "./check-capture-bundle.mjs";

const fail = (message) => {
  console.error(`capture bundle test: ${message}`);
  process.exit(1);
};
const same = (name, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want))
    fail(
      `${name}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`,
    );
};
const includes = (name, text, ...parts) => {
  for (const part of parts)
    if (!String(text).includes(part))
      fail(
        `${name}: expected ${JSON.stringify(text)} to include ${JSON.stringify(part)}`,
      );
};
const noFlag = /(^|\s)--[a-z]/;

const inClosure = `the entry's static closure does not carry oidc-client-ts ("${LIBRARY_MARKER}"), so a renewal, sign-in or sign-out would wait on a chunk fetch`;
const outside = (file) =>
  `${file} carries oidc-client-ts ("${LIBRARY_MARKER}") outside the entry's static closure`;
const dynamicOnly = `${AUTH_CHUNK} is reachable only through a dynamic import`;
const lazy = {
  "index.html": {
    file: "entry.js",
    isEntry: true,
    dynamicImports: [AUTH_CHUNK],
  },
  [AUTH_CHUNK]: { file: "oidc.js" },
};
const eager = {
  "index.html": { file: "entry.js", isEntry: true, imports: [AUTH_CHUNK] },
  [AUTH_CHUNK]: { file: "oidc.js" },
};
const inlined = { "index.html": { file: "entry.js", isEntry: true } };
const withLazyCopy = {
  "index.html": {
    file: "entry.js",
    isEntry: true,
    dynamicImports: ["_copy"],
  },
  _copy: { file: "copy.js" },
};
const text = (files) => (file) => files[file] ?? "";
const authCases = [
  [
    "the sign-in library in a chunk that the entry imports statically passes",
    authLibraryFindings(
      eager,
      "index.html",
      text({ "oidc.js": LIBRARY_MARKER }),
    ),
    [],
  ],
  [
    "the sign-in library inlined into the entry passes",
    authLibraryFindings(
      inlined,
      "index.html",
      text({ "entry.js": LIBRARY_MARKER }),
    ),
    [],
  ],
  [
    "the sign-in library behind a dynamic import is refused",
    authLibraryFindings(
      lazy,
      "index.html",
      text({ "oidc.js": LIBRARY_MARKER }),
    ),
    [inClosure, outside("oidc.js"), dynamicOnly],
  ],
  [
    "a second copy of the sign-in library in a lazy chunk is refused",
    authLibraryFindings(
      withLazyCopy,
      "index.html",
      text({ "entry.js": LIBRARY_MARKER, "copy.js": LIBRARY_MARKER }),
    ),
    [outside("copy.js")],
  ],
  [
    "the sign-in module behind a dynamic import is refused, though the entry holds the library",
    authLibraryFindings(
      lazy,
      "index.html",
      text({ "entry.js": LIBRARY_MARKER }),
    ),
    [dynamicOnly],
  ],
  [
    "a build with no sign-in library is refused",
    authLibraryFindings(inlined, "index.html", text({})),
    [inClosure],
  ],
];
for (const [name, found, want] of authCases) same(name, found, want);
const bytes = (files) => (file) => Buffer.from(files[file] ?? "");
const twice = {
  "index.html": {
    file: "entry.js",
    isEntry: true,
    imports: ["_a"],
    css: ["a.css"],
    assets: ["f.woff2", "f.woff", "logo.png"],
  },
  _a: { file: "a.js", css: ["a.css", "b.css"], assets: ["f.woff2"] },
};
const files = {
  "a.css": "a{color:red}".repeat(50),
  "b.css": "b{color:blue}".repeat(50),
  "f.woff2": "WOFF2",
  "f.woff": "WOFF",
  "logo.png": "PNGPNGPNGPNG",
};
const sums = closureAssets(twice, ["index.html", "_a"], bytes(files));
const wantCss =
  gzipSync(Buffer.from(files["a.css"])).length +
  gzipSync(Buffer.from(files["b.css"])).length;
same(
  "a stylesheet or font that two chunks name is counted once, and an image not at all",
  sums,
  {
    cssFiles: ["a.css", "b.css"],
    fontFiles: ["f.woff2", "f.woff"],
    cssGzipBytes: wantCss,
    fontBytes: 9,
  },
);

const closureManifest = {
  "index.html": {
    file: "entry.js",
    isEntry: true,
    imports: ["_a", "_b"],
    dynamicImports: ["lazy"],
    css: ["e.css"],
  },
  _a: { file: "a.js", imports: ["_b"] },
  _b: { file: "b.js" },
  lazy: { file: "lazy.js", css: ["l.css"] },
};
const closureFiles = {
  "entry.js": "entry".repeat(40),
  "a.js": "alpha".repeat(30),
  "b.js": "bravo".repeat(20),
  "lazy.js": "lazy".repeat(50),
  "e.css": "e{margin:0}".repeat(30),
  "l.css": "l{margin:1px}".repeat(30),
};
const gz = (name) => gzipSync(Buffer.from(closureFiles[name])).length;
const measured = entryFigures(
  closureManifest,
  "index.html",
  bytes(closureFiles),
);
same(
  "the entry's chunks are those it imports statically, each once",
  measured.chunks.map((c) => c.file),
  ["entry.js", "a.js", "b.js"],
);
same("a lazy chunk and its stylesheet count in no figure", measured.figures, {
  entryClosureGzipBytes: gz("entry.js") + gz("a.js") + gz("b.js"),
  entryCssGzipBytes: gz("e.css"),
  entryFontBytes: 0,
});

const lazyCapture = {
  "index.html": {
    file: "entry.js",
    isEntry: true,
    dynamicImports: ["src/capture/Sheet.tsx"],
  },
  "src/capture/Sheet.tsx": { file: "sheet.js" },
};
const eagerCapture = {
  "index.html": {
    file: "entry.js",
    isEntry: true,
    imports: ["src/capture/Sheet.tsx"],
  },
  "src/capture/Sheet.tsx": { file: "sheet.js" },
};
const sheet = "src/capture/Sheet.tsx";
const lazyFound = lazyDriverFindings(lazyCapture, "index.html", {
  "sheet.js": [sheet],
});
same("a capture module only lazily reachable: count", lazyFound.length, 1);
if (
  !lazyFound[0].startsWith(
    "src/capture/Sheet.tsx is reachable from the entry only through a dynamic import",
  )
)
  fail(`lazy capture module: got ${JSON.stringify(lazyFound)}`);
same(
  "a capture module imported statically",
  lazyDriverFindings(eagerCapture, "index.html", { "sheet.js": [sheet] }),
  [],
);

const office = "src/views/Office.tsx";
const lateOffice = {
  "index.html": {
    file: "entry.js",
    isEntry: true,
    dynamicImports: [office],
  },
  [office]: { file: "office.js", imports: ["_shared"] },
  _shared: { file: "shared.js" },
};
const lateCases = [
  [
    "folded into a late office page",
    { "entry.js": [], "office.js": [office, sheet], "shared.js": [] },
    `${sheet} is reachable from the entry only through a dynamic import, in office.js.`,
  ],
  [
    "in a chunk that late pages share",
    { "entry.js": [], "office.js": [office], "shared.js": [sheet] },
    `${sheet} is reachable from the entry only through a dynamic import, in shared.js.`,
  ],
  [
    "a driver screen folded into a late office page",
    {
      "entry.js": [],
      "office.js": [office, "src/driver/Home.tsx"],
      "shared.js": [],
    },
    "src/driver/Home.tsx is reachable from the entry only through a dynamic import, in office.js.",
  ],
  [
    "a late chunk that the list leaves out",
    { "entry.js": [], "office.js": [office] },
    "shared.js is not in .vite/chunk-modules.json",
  ],
  [
    "loaded with the entry, which a late office page also imports",
    { "entry.js": [sheet], "office.js": [office], "shared.js": [] },
    null,
  ],
];
for (const [name, modules, want] of lateCases) {
  const found = lazyDriverFindings(lateOffice, "index.html", modules);
  same(`${name}: count`, found.length, want === null ? 0 : 1);
  if (want !== null) includes(name, found[0], want);
}

const [JS, CSS, FONT] = FIGURES.map((f) => f.key);
const figs = (js, css, fonts) => ({
  [JS]: js,
  [CSS]: css,
  [FONT]: fonts,
});
const ceilings = (js, css, fonts) => {
  const values = [js, css, fonts];
  return Object.fromEntries(
    FIGURES.map(({ key }, i) => [key, { ceiling: values[i], reason: "r" }]),
  );
};
same("at every ceiling", budgetFindings(figs(5, 6, 7), ceilings(5, 6, 7)), []);
const limits = [5, 6, 7];
for (const [i, f] of FIGURES.entries()) {
  const values = limits.map((v, j) => (j === i ? v + 1 : v));
  const found = budgetFindings(figs(...values), ceilings(...limits));
  same(`${f.name} one byte past: count`, found.length, 1);
  includes(
    `${f.name} one byte past`,
    found[0],
    f.name,
    f.key,
    "1 past its ceiling",
    "React.lazy",
    "raise the ceiling by hand",
    "with its reason",
    "say why in the PR",
  );
  if (noFlag.test(found[0])) fail(`${f.name} one byte past names a flag`);
}
const two = budgetFindings(figs(6, 7, 7), ceilings(5, 6, 7));
same("two past: count", two.length, 2);
includes("two past, first", two[0], "entry JS");
includes("two past, second", two[1], "entry CSS");

const load = (value) =>
  loadBudget(() => (typeof value === "string" ? value : JSON.stringify(value)));
const withKey = (key, entry) => ({ ...ceilings(5, 6, 7), [key]: entry });
same("valid budget", load(ceilings(5, 6, 7)), {
  budget: ceilings(5, 6, 7),
  problem: null,
});
const noFile = loadBudget(() => {
  throw Object.assign(new Error("ENOENT: no such file"), { code: "ENOENT" });
});
if (!/^no web\/bundle-budget\.json/.test(noFile.problem ?? ""))
  fail(`no file: got ${JSON.stringify(noFile)}`);
const refusals = [
  ["no file", noFile, [], []],
  ["does not parse", load("{"), ["does not parse"], []],
  ["array", load("[]"), ["not a JSON object"], []],
  ["null", load("null"), ["not a JSON object"], []],
  ["number", load("5"), ["not a JSON object"], []],
  ["no ceiling", load(withKey(JS, { reason: "r" })), [JS], []],
  [
    "ceiling a string",
    load(withKey(JS, { ceiling: "5", reason: "r" })),
    [JS],
    [],
  ],
  ["no reason", load(withKey(CSS, { ceiling: 6 })), [CSS], []],
  [
    "reason of spaces",
    load(withKey(FONT, { ceiling: 7, reason: "  " })),
    [FONT],
    [],
  ],
  [
    "ceiling that parses to Infinity",
    load(
      `{"${JS}":{"ceiling":1e999,"reason":"r"},"${CSS}":{"ceiling":6,"reason":"r"},"${FONT}":{"ceiling":7,"reason":"r"}}`,
    ),
    [JS],
    [CSS, FONT],
  ],
  [
    "ceiling negative",
    load(withKey(JS, { ceiling: -1, reason: "r" })),
    [JS],
    [],
  ],
  [
    "ceiling fractional",
    load(withKey(JS, { ceiling: 1.5, reason: "r" })),
    [JS],
    [],
  ],
  [
    "key left out",
    load(
      Object.fromEntries(
        Object.entries(ceilings(5, 6, 7)).filter(([k]) => k !== FONT),
      ),
    ),
    [FONT],
    [],
  ],
  [
    "old bare-number shape",
    load({ [JS]: 168821, [CSS]: 6607, [FONT]: 70188 }),
    [JS, CSS, FONT],
    [],
  ],
];
for (const [name, loaded, want, unwanted] of refusals) {
  if (loaded.budget !== null || typeof loaded.problem !== "string")
    fail(`${name}: expected a refusal, got ${JSON.stringify(loaded)}`);
  includes(name, loaded.problem, ...want);
  for (const part of unwanted)
    if (loaded.problem.includes(part))
      fail(`${name}: ${JSON.stringify(loaded.problem)} names ${part}`);
  if (noFlag.test(loaded.problem)) fail(`${name}: the refusal names a flag`);
}

const refused = verdict(["FAIL: earlier"], load("{"), figs(5, 6, 7));
same("a refused budget keeps earlier findings: code", refused.code, 2);
same("a refused budget keeps earlier findings", refused.errors, [
  "FAIL: earlier",
  load("{").problem,
]);
const past = verdict(
  ["FAIL: earlier"],
  { budget: ceilings(5, 6, 7), problem: null },
  figs(6, 6, 7),
);
same("a figure past keeps earlier findings: code", past.code, 1);
same(
  "a figure past keeps earlier findings: first",
  past.errors[0],
  "FAIL: earlier",
);
if (!(past.errors[1] ?? "").startsWith("FAIL: entry JS"))
  fail(`a figure past: got ${JSON.stringify(past)}`);
same(
  "pass",
  verdict([], { budget: ceilings(5, 6, 7), problem: null }, figs(5, 6, 7)),
  { errors: [], code: 0 },
);

same("no arguments", argumentProblem([]), null);
for (const args of [
  ["--self-test"],
  ["--ceiling"],
  ["--write"],
  ["--self-test", "--write"],
  ["extra"],
])
  includes(
    `unknown ${args.join(" ")}`,
    argumentProblem(args),
    "unknown arguments",
    ...args,
    "a ceiling is raised by hand",
  );

const folder = mkdtempSync(join(tmpdir(), "capture-bundle-"));
const linked = join(folder, "scripts");
symlinkSync(fileURLToPath(new URL(".", import.meta.url)), linked, "junction");
const throughLink = spawnSync(
  process.execPath,
  [join(linked, "check-capture-bundle.mjs"), "extra"],
  { encoding: "utf8" },
);
rmSync(folder, { recursive: true, force: true });
same("started through a linked folder: exit", throughLink.status, 2);
includes(
  "started through a linked folder",
  throughLink.stderr,
  "unknown arguments",
);

console.log("capture bundle test: all cases pass");
