import { afterEach, expect, it } from "vitest";

import { focusRegion } from "./focusRegion";

afterEach(() => document.body.replaceChildren());

it("keeps the region focusable while its window is away, and only until focus moves on", () => {
  const region = document.createElement("main");
  const button = document.createElement("button");
  region.append(button);
  document.body.append(region);
  focusRegion(region);

  // Leaving the window sends blur, but document.activeElement stays.
  region.dispatchEvent(new FocusEvent("blur"));
  expect(region).toHaveFocus();
  expect(region).toHaveAttribute("tabindex", "-1");

  button.focus();
  expect(region).not.toHaveAttribute("tabindex");
});
