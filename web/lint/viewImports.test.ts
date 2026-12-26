// @vitest-environment node
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const eslint = new ESLint({ cwd: fileURLToPath(new URL("..", import.meta.url)) });
const VIEW = "src/dashboard/atRisk.view.ts";

async function restricted(code: string): Promise<number> {
  const results = await eslint.lintText(code, { filePath: VIEW });
  const messages = results.flatMap((r) => r.messages);
  const fatal = messages.find((m) => m.fatal);
  if (fatal) throw new Error(`${VIEW}: the planted file did not parse: ${fatal.message}`);
  return messages.filter((m) => m.ruleId === "@typescript-eslint/no-restricted-imports").length;
}

describe("a view model's import bans", { timeout: 60_000 }, () => {
  it("refuse React, a component, the theme, a fetcher, a query hook and Dexie", async () => {
    const probe = [
      'import { useState } from "react";',
      'import { Button } from "../ui/Button";',
      'import { themes } from "../theme/tokens";',
      'import { fetchDepots } from "../api/units";',
      'import * as data from "./dashboard.data";',
      'import Dexie from "dexie";',
      "export const all = [useState, Button, themes, fetchDepots, data, Dexie];",
      "",
    ].join("\n");
    expect(await restricted(probe)).toBe(6);
  });

  it("are not counted on a probe that does not parse", async () => {
    await expect(restricted("export const all = [;\n")).rejects.toThrow(/did not parse/);
  });

  it("let it import domain/, format/ and wire and component types", async () => {
    const probe = [
      'import type { TyreAtRisk } from "../api/dashboard";',
      'import type { Band } from "../ui/BandChart";',
      'import { casingBasisLabel } from "../domain/vocabulary";',
      'import { formatMm } from "../format/numbers";',
      "export type Row = [TyreAtRisk, Band];",
      "export const all = [casingBasisLabel, formatMm];",
      "",
    ].join("\n");
    expect(await restricted(probe)).toBe(0);
  });
});
