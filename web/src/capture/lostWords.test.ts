import { describe, expect, it } from "vitest";

import { lostWords } from "./lostWords";

describe("lostWords", () => {
  // CR-8: a draft with no captured position can still hold a photo, a damage
  // type or the tyre report, and the discard deletes them too.
  it("does not read a draft with nothing captured as holding nothing", () => {
    expect(lostWords(0, 0)).toBe(
      "No positions captured yet. Any photo, damage note or tyre report taken will be lost.",
    );
  });

  it("names the captured positions and the absent-spare marks", () => {
    expect(lostWords(2, 1)).toBe('2 captured positions and 1 "No spare" mark will be lost.');
  });
});
