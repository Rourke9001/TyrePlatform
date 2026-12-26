// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { INFLATION_BAND_KEYS, odometerSourceLabel } from "../src/domain/vocabulary";

function routine(name: string): string {
  const file = new URL(`../../db/routines/${name}.sql`, import.meta.url);
  return readFileSync(fileURLToPath(file), "utf8");
}

describe("the words the database also writes", () => {
  it("names each odometer source as app.odometer_reading_words does", () => {
    const words = [
      ...routine("odometer_reading_words").matchAll(/WHEN '(\w+)'\s+THEN '([^']+)'/g),
    ].map((m) => [m[1], m[2]]);
    const onlyAnImportWrites = "FILE";
    const read = words.filter(([source]) => source !== onlyAnImportWrites);
    expect(words).toHaveLength(9);
    expect(read).toHaveLength(8);
    expect(read.map(([source]) => [source, odometerSourceLabel(source)])).toEqual(read);
  });

  it("knows the inflation bands of app.inflation_compliance, in its order", () => {
    const values =
      /\(VALUES ([^A-Z]*)\) AS bands\(ordinal, key\)/.exec(routine("inflation_compliance"))?.[1] ??
      "";
    const keys = [...values.matchAll(/\((\d),'(\w+)'\)/g)].map((m) => [Number(m[1]), m[2]]);
    expect(keys).toEqual(INFLATION_BAND_KEYS.map((key, i) => [i + 1, key]));
  });
});
