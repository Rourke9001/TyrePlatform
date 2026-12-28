import { render } from "@testing-library/react";
import { expect, it } from "vitest";

import { Whole } from "./Whole";
import wholeCss from "./Whole.css?raw";

it.each([
  [1, "tr-whole"],
  [18, "tr-whole"],
  [19, "tr-long"],
  [200, "tr-long"],
])("draws a text of %i characters as %s", (length, drawnAs) => {
  const words = "A".repeat(length);
  const { container } = render(<Whole>{words}</Whole>);
  expect(container.innerHTML).toBe(`<span class="${drawnAs}">${words}</span>`);
});

it("keeps a short text on one line, and lets a long one break anywhere", () => {
  expect(wholeCss).toMatch(/\.tr-whole \{[^}]*white-space: nowrap;/);
  expect(wholeCss).toMatch(/\.tr-long \{[^}]*overflow-wrap: anywhere;/);
});
