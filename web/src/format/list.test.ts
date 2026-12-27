import { expect, it } from "vitest";

import { andList } from "./list";

it.each([
  [[], ""],
  [["SBX-T01"], "SBX-T01"],
  [["SBX-T01", "SBX-T02"], "SBX-T01 and SBX-T02"],
  [["SBX-T01", "SBX-T02", "SBX-T03"], "SBX-T01, SBX-T02 and SBX-T03"],
])("reads %j as a person would say it", (words, said) => {
  expect(andList(words)).toBe(said);
});
