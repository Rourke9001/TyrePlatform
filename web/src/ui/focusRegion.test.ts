import { afterEach, expect, it } from "vitest";

import { focusRegion } from "./focusRegion";

afterEach(() => document.body.replaceChildren());

it("keeps the region focusable while its window is away, and only until focus moves on", () => {
  const region = document.createElement("main");
  const button = document.createElement("button");
  region.append(button);
  document.body.append(region);
  focusRegion(region);

  region.dispatchEvent(new FocusEvent("blur"));
  expect(region).toHaveFocus();
  expect(region).toHaveAttribute("tabindex", "-1");

  button.focus();
  expect(region).not.toHaveAttribute("tabindex");
});

it("leaves a tabindex that the page gave alone", () => {
  const heading = document.createElement("h1");
  heading.tabIndex = -1;
  const button = document.createElement("button");
  document.body.append(heading, button);
  focusRegion(heading);
  expect(heading).toHaveFocus();
  button.focus();
  expect(heading).toHaveAttribute("tabindex", "-1");
});
