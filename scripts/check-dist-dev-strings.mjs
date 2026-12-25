import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const FORBIDDEN = ["X-Tenant-ID", "X-User-ID", "tyre.dev.", "/dev/design"];
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function findings(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const text = readFileSync(file, "utf8");
    for (const s of FORBIDDEN) if (text.includes(s)) out.push(`${file}: ${s}`);
  }
  return out;
}

if (process.argv.includes("--self-test")) {
  const dir = mkdtempSync(join(tmpdir(), "dist-dev-strings-"));
  try {
    writeFileSync(join(dir, "clean.js"), "const a = 1;");
    if (findings(dir).length !== 0) throw new Error("a clean file was flagged");
    for (const s of FORBIDDEN) {
      writeFileSync(join(dir, "dirty.js"), `f("${s}")`);
      if (findings(dir).length !== 1) throw new Error(`a planted ${s} was missed`);
    }
  } catch (err) {
    console.error(`self-test: ${err.message}`);
    process.exit(1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  console.log("self-test: OK");
  process.exit(0);
}

const dist = resolve(root, "web/dist");
if (!existsSync(dist)) {
  console.error('no web/dist; run "npm run build" in web/ first');
  process.exit(2);
}
let found;
try {
  found = findings(dist);
} catch (err) {
  console.error(`could not read web/dist: ${err.message}`);
  process.exit(2);
}
if (found.length > 0) {
  for (const f of found) {
    console.error(`FAIL: ${f}; put the code that holds this string behind import.meta.env.DEV`);
  }
  process.exit(1);
}
console.log("OK: no dev-only strings in web/dist");
