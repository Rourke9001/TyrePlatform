// @vitest-environment node
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { expect, it } from "vitest";

const eslint = new ESLint({ cwd: fileURLToPath(new URL("..", import.meta.url)) });

async function refused(line: string): Promise<number> {
  const code = `import type { Money } from "../api/money";\n${line}\n`;
  const results = await eslint.lintText(code, { filePath: "src/dashboard/atRisk.view.ts" });
  return results.flatMap((r) => r.messages).filter((m) => m.ruleId === "house/money-stays-string")
    .length;
}

it("refuses arithmetic on the app's own Money type, and passes a copy", async () => {
  expect(await refused("export const n = (m: Money) => Number(m);")).toBe(1);
  expect(await refused("export const s = (m: Money): string => m;")).toBe(0);
}, 60_000);
