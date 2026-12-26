import { expect, it } from "vitest";

import { forceNarrow } from "./media";

it("forces a narrow screen and answers nothing else", () => {
  const restore = forceNarrow();
  try {
    expect(window.matchMedia("(max-width: 1023px)").matches).toBe(true);
    expect(window.matchMedia("(prefers-reduced-motion: reduce)").matches).toBe(false);
    expect(window.matchMedia("(prefers-color-scheme: dark)").matches).toBe(false);
  } finally {
    restore();
  }
});
