// @vitest-environment node
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const eslint = new ESLint({ cwd: fileURLToPath(new URL("..", import.meta.url)) });

async function refused(code: string, filePath: string): Promise<number> {
  const results = await eslint.lintText(code, { filePath });
  return results.flatMap((r) => r.messages).filter((m) => m.ruleId === "house/tables-in-ui").length;
}

const drawn = 'export const T = () => <table className="x"></table>;\n';

describe("a page's own table", { timeout: 60_000 }, () => {
  it.each([
    ["written as JSX", drawn],
    [
      "made with createElement",
      'import { createElement } from "react";\nexport const t = createElement("table");\n',
    ],
    [
      "made with React.createElement",
      'import * as React from "react";\nexport const t = React.createElement("table");\n',
    ],
  ])("is refused, %s", async (_, code) => {
    expect(await refused(code, "src/dashboard/Dashboard.tsx")).toBe(1);
    expect(await refused(code, "src/fleet/unit/UnitDetail.tsx")).toBe(1);
  });

  it("is allowed in src/ui/, and a DataTable anywhere", async () => {
    expect(await refused(drawn, "src/ui/DataTable.tsx")).toBe(0);
    const list =
      'import { DataTable } from "../ui/DataTable";\nexport const T = () => <DataTable />;\n';
    expect(await refused(list, "src/dashboard/Dashboard.tsx")).toBe(0);
  });
});
