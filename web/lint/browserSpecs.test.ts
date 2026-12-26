// @vitest-environment node
import { readdirSync } from "node:fs";
import { matchesGlob } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, it } from "vitest";

import config from "../playwright.config";
import productionConfig from "../playwright.production.config";

const FOLDER = fileURLToPath(new URL("../e2e", import.meta.url));

const runBy = [...(config.projects ?? []), productionConfig]
  .flatMap((project) => project.testMatch ?? [])
  .map(
    (match) => (path: string) =>
      typeof match === "string" ? matchesGlob(path, match) : match.test(path),
  );

it("runs every browser spec in some project, so none is left out in silence", () => {
  const specs = readdirSync(FOLDER, { recursive: true, encoding: "utf8" })
    .map((file) => `e2e/${file.replaceAll("\\", "/")}`)
    .filter((file) => /\.(spec|setup)\.ts$/.test(file));
  expect(specs.length).toBeGreaterThan(0);
  expect(specs.filter((spec) => !runBy.some((runs) => runs(spec)))).toEqual([]);
});
