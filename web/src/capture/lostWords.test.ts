import { describe, expect, it } from "vitest";

import { lostWords } from "./lostWords";

describe("lostWords", () => {
  it("does not read a draft with nothing captured as holding nothing", () => {
    expect(lostWords(0, 0)).toBe(
      "No positions captured yet. Any photo, damage note, tyre report or review comment will be lost.",
    );
  });

  it("names the captured positions and the absent-spare marks, and what else goes with them", () => {
    expect(lostWords(2, 1)).toBe(
      '2 captured positions and 1 "No spare" mark will be lost. So will any photo, damage note, tyre report or review comment.',
    );
  });
});
