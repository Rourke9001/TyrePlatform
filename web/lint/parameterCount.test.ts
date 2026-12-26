// @vitest-environment node
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const eslint = new ESLint({ cwd: fileURLToPath(new URL("..", import.meta.url)) });

async function refused(code: string): Promise<number[]> {
  const results = await eslint.lintText(code, { filePath: "src/capture/rig.ts" });
  return results
    .flatMap((r) => r.messages)
    .filter((m) => m.fatal === true || m.ruleId === "max-params")
    .map((m) => m.line);
}

const six = "(a: 1, b: 1, c: 1, d: 1, e: 1, f: 1)";
const five = "(a: 1, b: 1, c: 1, d: 1, e: 1)";

const forms = (parameters: string) =>
  [
    `export function declared${parameters} {}`,
    `export const arrow = ${parameters} => undefined;`,
    `export const expression = function ${parameters} {};`,
    `export const object = { method${parameters} {} };`,
    `export class Class { method${parameters} {} }`,
  ].join("\n");

describe("the limit on parameters", { timeout: 60_000 }, () => {
  it("refuses a sixth parameter in every form of a function", async () => {
    expect(await refused(forms(six))).toEqual([1, 2, 3, 4, 5]);
  });

  it("passes five", async () => {
    expect(await refused(forms(five))).toEqual([]);
  });
});
