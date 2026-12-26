import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dist = resolve(root, "web/dist");
const budgetPath = resolve(root, "web/bundle-budget.json");

export const LIBRARY_MARKER = "_signoutStart";
export const AUTH_CHUNK = "src/auth/oidc.ts";

function closures(manifest, entryKey) {
  const seen = new Set();
  const order = [];
  (function visit(key) {
    if (seen.has(key)) return;
    seen.add(key);
    order.push(key);
    for (const dep of manifest[key].imports ?? []) visit(dep);
  })(entryKey);
  const reachable = new Set();
  (function visitAll(key) {
    if (reachable.has(key)) return;
    reachable.add(key);
    const chunk = manifest[key];
    for (const dep of [
      ...(chunk.imports ?? []),
      ...(chunk.dynamicImports ?? []),
    ])
      visitAll(dep);
  })(entryKey);
  return { seen, order, reachable };
}

export function authLibraryFindings(manifest, entryKey, readChunk) {
  const { seen, order } = closures(manifest, entryKey);
  const out = [];
  if (
    !order.some((key) => readChunk(manifest[key].file).includes(LIBRARY_MARKER))
  )
    out.push(
      `the entry's static closure does not carry oidc-client-ts ("${LIBRARY_MARKER}"), so a renewal, sign-in or sign-out would wait on a chunk fetch`,
    );
  for (const [key, chunk] of Object.entries(manifest)) {
    if (seen.has(key) || !chunk.file.endsWith(".js")) continue;
    if (readChunk(chunk.file).includes(LIBRARY_MARKER))
      out.push(
        `${chunk.file} carries oidc-client-ts ("${LIBRARY_MARKER}") outside the entry's static closure`,
      );
  }
  if (manifest[AUTH_CHUNK] && !seen.has(AUTH_CHUNK))
    out.push(`${AUTH_CHUNK} is reachable only through a dynamic import`);
  return out;
}

const FONT_FILE = /\.woff2?$/;
export function closureAssets(manifest, order, readBytes) {
  const css = new Map();
  const fonts = new Map();
  for (const key of order) {
    for (const file of manifest[key].css ?? [])
      if (!css.has(file)) css.set(file, gzipSync(readBytes(file)).length);
    for (const file of manifest[key].assets ?? [])
      if (FONT_FILE.test(file) && !fonts.has(file))
        fonts.set(file, readBytes(file).length);
  }
  const sum = (m) => [...m.values()].reduce((a, b) => a + b, 0);
  return {
    cssFiles: [...css.keys()],
    fontFiles: [...fonts.keys()],
    cssGzipBytes: sum(css),
    fontBytes: sum(fonts),
  };
}

export const FIGURES = [
  {
    key: "entryClosureGzipBytes",
    name: "entry JS",
    unit: "gzip bytes",
  },
  {
    key: "entryCssGzipBytes",
    name: "entry CSS",
    unit: "gzip bytes",
  },
  {
    key: "entryFontBytes",
    name: "entry fonts",
    unit: "bytes",
  },
];

export function argumentProblem(args) {
  if (args.length === 0) return null;
  return (
    `unknown arguments: ${args.join(" ")}. Run with none to check. ` +
    "No flag writes web/bundle-budget.json; a ceiling is raised by hand."
  );
}

function readDist(distDir) {
  const path = resolve(distDir, ".vite/manifest.json");
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    return {
      problem: `no manifest at ${path}; run "npm run build" in web/ first (${err.message})`,
    };
  }
  const entryKey = Object.keys(manifest).find((k) => manifest[k].isEntry);
  if (!entryKey) return { problem: `manifest at ${path} has no entry chunk` };
  return { manifest, entryKey, problem: null };
}

export function entryFigures(manifest, entryKey, readBytes) {
  const { order } = closures(manifest, entryKey);
  const chunks = order.map((key) => {
    const file = manifest[key].file;
    return { key, file, gzipBytes: gzipSync(readBytes(file)).length };
  });
  const assets = closureAssets(manifest, order, readBytes);
  return {
    chunks,
    cssFiles: assets.cssFiles,
    fontFiles: assets.fontFiles,
    figures: {
      entryClosureGzipBytes: chunks.reduce((sum, c) => sum + c.gzipBytes, 0),
      entryCssGzipBytes: assets.cssGzipBytes,
      entryFontBytes: assets.fontBytes,
    },
  };
}

function readChunkModules(distDir) {
  const path = resolve(distDir, ".vite/chunk-modules.json");
  try {
    return { modules: JSON.parse(readFileSync(path, "utf8")), problem: null };
  } catch (err) {
    return {
      problem: `no list of each chunk's files at ${path}; web/vite.config.ts writes it, so run "npm run build" in web/ first (${err.message})`,
    };
  }
}

export function lazyDriverFindings(manifest, entryKey, modules) {
  const { seen, reachable } = closures(manifest, entryKey);
  const late = new Map();
  const unlisted = [];
  for (const key of reachable) {
    if (seen.has(key)) continue;
    const { file } = manifest[key];
    if (!modules[file])
      unlisted.push(
        `${file} is not in .vite/chunk-modules.json, so what it holds cannot be checked`,
      );
    for (const path of [key, ...(modules[file] ?? [])])
      if (/^src\/(capture|driver)\//.test(path)) late.set(path, file);
  }
  return [
    ...unlisted,
    ...[...late].map(
      ([path, file]) =>
        `${path} is reachable from the entry only through a dynamic import, in ${file}. ` +
        "The capture and driver modules load with the entry (ADR-0009, CLAUDE.md rule 7); import it statically from a file that loads with the entry.",
    ),
  ];
}

function isByteCount(v) {
  return Number.isSafeInteger(v) && v >= 0;
}

export function loadBudget(readText) {
  let text;
  try {
    text = readText();
  } catch (err) {
    return {
      budget: null,
      problem:
        err.code === "ENOENT"
          ? "no web/bundle-budget.json. It holds the capture entry's three ceilings and their reasons; restore it from develop."
          : `web/bundle-budget.json cannot be read (${err.message})`,
    };
  }
  let budget;
  try {
    budget = JSON.parse(text);
  } catch (err) {
    return {
      budget: null,
      problem: `web/bundle-budget.json does not parse (${err.message}). Fix the hand edit, or restore the file from develop.`,
    };
  }
  if (budget === null || typeof budget !== "object" || Array.isArray(budget)) {
    return {
      budget: null,
      problem:
        "web/bundle-budget.json is not a JSON object holding the three ceilings.",
    };
  }
  const bad = FIGURES.filter(({ key }) => {
    const entry = budget[key];
    return !(
      entry !== null &&
      typeof entry === "object" &&
      isByteCount(entry.ceiling) &&
      typeof entry.reason === "string" &&
      entry.reason.trim() !== ""
    );
  });
  if (bad.length > 0) {
    return {
      budget: null,
      problem: bad
        .map(
          ({ key }) =>
            `web/bundle-budget.json: ${key} needs a "ceiling" in whole bytes and a non-empty "reason".`,
        )
        .join("\n"),
    };
  }
  return { budget, problem: null };
}

export function budgetFindings(figures, budget) {
  const out = [];
  for (const { key, name, unit } of FIGURES) {
    const value = figures[key];
    const { ceiling } = budget[key];
    if (value > ceiling) {
      out.push(
        `${name} is ${value} ${unit}, ${value - ceiling} past its ceiling of ${ceiling} (${key} in web/bundle-budget.json). ` +
          "Put the new import behind React.lazy (never oidc-client-ts). " +
          "If the growth is the capture route's own, raise the ceiling by hand in web/bundle-budget.json with its reason, and say why in the PR.",
      );
    }
  }
  return out;
}

export function verdict(findings, loaded, figures) {
  if (loaded.problem !== null) {
    return { errors: [...findings, loaded.problem], code: 2 };
  }
  const errors = [
    ...findings,
    ...budgetFindings(figures, loaded.budget).map((f) => `FAIL: ${f}`),
  ];
  return { errors, code: errors.length > 0 ? 1 : 0 };
}

function main() {
  const refused = argumentProblem(process.argv.slice(2));
  if (refused !== null) {
    console.error(refused);
    process.exit(2);
  }

  const read = readDist(dist);
  if (read.problem !== null) {
    console.error(read.problem);
    process.exit(2);
  }
  const { manifest, entryKey } = read;
  const listed = readChunkModules(dist);
  if (listed.problem !== null) {
    console.error(listed.problem);
    process.exit(2);
  }

  const findings = [
    ...authLibraryFindings(manifest, entryKey, (file) =>
      readFileSync(resolve(dist, file), "utf8"),
    ),
    ...lazyDriverFindings(manifest, entryKey, listed.modules),
  ].map((f) => `FAIL: ${f}`);

  const { chunks, cssFiles, fontFiles, figures } = entryFigures(
    manifest,
    entryKey,
    (file) => readFileSync(resolve(dist, file)),
  );

  console.log(
    `entry closure: ${chunks.length} chunks, ${figures.entryClosureGzipBytes} gzip bytes`,
  );
  for (const c of chunks)
    console.log(`  ${c.gzipBytes.toString().padStart(8)}  ${c.file}`);
  console.log(
    `entry CSS: ${cssFiles.length} files, ${figures.entryCssGzipBytes} gzip bytes`,
  );
  console.log(
    `entry fonts: ${fontFiles.length} files, ${figures.entryFontBytes} bytes`,
  );

  const loaded = loadBudget(() => readFileSync(budgetPath, "utf8"));
  const { errors, code } = verdict(findings, loaded, figures);
  if (code !== 0) {
    for (const e of errors) console.error(e);
    process.exit(code);
  }
  console.log(
    `OK: ${FIGURES.map((f) => {
      const ceiling = loaded.budget[f.key].ceiling;
      return `${f.name} ${figures[f.key]} of ${ceiling} ${f.unit} (${ceiling - figures[f.key]} left)`;
    }).join(", ")}`,
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  main();
