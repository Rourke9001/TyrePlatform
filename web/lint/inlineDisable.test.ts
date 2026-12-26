// @vitest-environment node
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const eslint = new ESLint({ cwd: fileURLToPath(new URL("..", import.meta.url)) });
const RULE = "@typescript-eslint/no-explicit-any";

async function refusals(code: string): Promise<number> {
  const results = await eslint.lintText(code, { filePath: "src/capture/rig.ts" });
  return results.flatMap((r) => r.messages).filter((m) => m.ruleId === RULE && m.severity === 2)
    .length;
}

describe("a lint rule turned off inside src/", { timeout: 60_000 }, () => {
  it.each([
    ["the next line", `// eslint-disable-next-line ${RULE}\nexport type A = any;\n`],
    ["its own line", `export type A = any; // eslint-disable-line ${RULE}\n`],
    ["the file", `/* eslint-disable */\nexport type A = any;\n`],
    ["a rule's setting", `/* eslint ${RULE}: "off" */\nexport type A = any;\n`],
  ])("is still refused, for %s", async (_, code) => {
    expect(await refusals(code)).toBe(1);
  });

  it("leaves a file that breaks no rule alone", async () => {
    expect(await refusals("export type A = string;\n")).toBe(0);
  });
});
