// @vitest-environment node
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const HERE: string = path.dirname(fileURLToPath(import.meta.url));

const REGISTRY_PATH: string = path.join(
  HERE,
  "..",
  "..",
  "api",
  "internal",
  "httpapi",
  "refusal_codes.json",
);

function loadRegistry(): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(REGISTRY_PATH, "utf-8"));
  const registry = parsed as Record<string, unknown>;
  delete registry._comment;
  return registry;
}

const ALWAYS_SPEAKABLE_ARRAY = /ALWAYS_SPEAKABLE\s*=\s*\[([^\]]*)\]/;
const SPEAKABLE_ARRAY = /speakable:\s*\[([^\]]*)\]/g;
const QUOTED_STRING = /"([^"]*)"/g;
const CODE_COMPARISON = /(?<!typeof \w+)(?:\.code|\blastCode)\s*===\s*"([^"]+)"/g;
const CODE_SHAPE = /^(TY[0-9]+|[a-z][a-z_]*)$/;

function isScreenFile(name: string): boolean {
  return name.endsWith(".ts") || name.endsWith(".tsx");
}

function isTestFile(name: string): boolean {
  return name.includes(".test.");
}

function isSharedFixture(fullPath: string): boolean {
  return fullPath.replace(/\\/g, "/").endsWith("/test/fixtures.ts");
}

function collectScreenFiles(dir: string): string[] {
  let files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full: string = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files = files.concat(collectScreenFiles(full));
    } else if (isScreenFile(entry.name) && !isTestFile(entry.name) && !isSharedFixture(full)) {
      files.push(full);
    }
  }
  return files;
}

function speakableCodesInSource(): { always: Set<string>; all: Set<string> } {
  const always = new Set<string>();
  const all = new Set<string>();
  const srcDir: string = path.join(HERE, "..", "src");
  for (const file of collectScreenFiles(srcDir)) {
    const text: string = readFileSync(file, "utf-8");

    const alwaysMatch = text.match(ALWAYS_SPEAKABLE_ARRAY);
    if (alwaysMatch) {
      for (const m of alwaysMatch[1].matchAll(QUOTED_STRING)) {
        always.add(m[1]);
        all.add(m[1]);
      }
    }
    for (const arrayMatch of text.matchAll(SPEAKABLE_ARRAY)) {
      for (const stringMatch of arrayMatch[1].matchAll(QUOTED_STRING)) {
        all.add(stringMatch[1]);
      }
    }
    for (const comparisonMatch of text.matchAll(CODE_COMPARISON)) {
      const value = comparisonMatch[1];
      if (CODE_SHAPE.test(value)) all.add(value);
    }
  }
  return { always, all };
}

const TY_SHAPE = /^TY[0-9]+$/;

function httpStatusOf(entry: unknown): unknown {
  if (typeof entry !== "object" || entry === null || !("httpStatus" in entry)) {
    return undefined;
  }
  return entry.httpStatus;
}

const PHOTO_REFUSAL_ARRAY = /PHOTO_REFUSAL_CODES\s*=\s*\[([^\]]*)\]/;

describe("the photograph queue's refusals are the route's own", () => {
  it("names only registered codes with a status", () => {
    const registry = loadRegistry();
    const text: string = readFileSync(path.join(HERE, "..", "src", "api", "photos.ts"), "utf-8");
    const match = text.match(PHOTO_REFUSAL_ARRAY);
    expect(match, "PHOTO_REFUSAL_CODES was not found in src/api/photos.ts").not.toBeNull();
    const codes = [...(match?.[1] ?? "").matchAll(QUOTED_STRING)].map((m) => m[1]);
    expect(codes.length).toBeGreaterThan(0);
    for (const code of codes) {
      expect(registry, `refusal_codes.json does not name ${code}`).toHaveProperty(code);
      expect(httpStatusOf(registry[code]), `${code} has no httpStatus`).toEqual(expect.any(Number));
    }
  });
});

describe("the refusal-code registry names every code a screen speaks", () => {
  it("covers ALWAYS_SPEAKABLE, every screen's speakable array and every direct code comparison", () => {
    const registry = loadRegistry();
    const { always, all } = speakableCodesInSource();
    expect(always.size).toBeGreaterThan(0);
    expect(all.size).toBeGreaterThan(always.size);
    for (const code of all) {
      expect(
        registry,
        `refusal_codes.json does not name ${code}, which a screen treats as speakable`,
      ).toHaveProperty(code);
    }
  });

  it("records every TY code a screen speaks as reachable over HTTP", () => {
    const registry = loadRegistry();
    const spokenTY = [...speakableCodesInSource().all].filter((code) => TY_SHAPE.test(code));
    expect(spokenTY.length).toBeGreaterThan(0);
    for (const code of spokenTY) {
      expect(
        httpStatusOf(registry[code]),
        `refusal_codes.json records ${code} as unreachable (null httpStatus), but a screen speaks it`,
      ).toEqual(expect.any(Number));
    }
  });
});
