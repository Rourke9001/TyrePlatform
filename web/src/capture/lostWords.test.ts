import { describe, expect, it } from "vitest";

import { lostWords } from "./lostWords";

describe("lostWords", () => {
  // CR-8: a draft with no captured position can still hold a photo, a damage
  // type or the tyre report, and the discard deletes them too.
  it("does not read a draft with nothing captured as holding nothing", () => {
    expect(lostWords(0, 0)).toBe(
      "No positions captured yet. Any photo, damage note, tyre report or review comment will be lost.",
    );
  });

  // TYRE-448: the review's two boxes are the draft's, and a tyre not read
  // can hold a photo, damage or the tyre report beside captured ones, so
  // the discard names them whatever else it names.
  it("names the captured positions and the absent-spare marks, and what else goes with them", () => {
    expect(lostWords(2, 1)).toBe(
      '2 captured positions and 1 "No spare" mark will be lost. So will any photo, damage note, tyre report or review comment.',
    );
  });
});
