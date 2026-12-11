import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { cssRules, declarations } from "../test/cssRules";
import { Checkbox } from "./Checkbox";
import { Keypad } from "./Keypad";
import { TreadReadings } from "./TreadReadings";
import { TyreTile } from "./TyreTile";

const sheets = import.meta.glob<string>("/src/**/*.css", {
  query: "?raw",
  import: "default",
  eager: true,
});

interface Found {
  file: string;
  selectors: string[];
  value: string;
}

function touchActions(): Found[] {
  const out: Found[] = [];
  for (const [file, css] of Object.entries(sheets)) {
    for (const rule of cssRules(css)) {
      for (const d of declarations(rule.body)) {
        if (d.property === "touch-action") {
          out.push({ file, selectors: rule.selectors, value: d.value.trim() });
        }
      }
    }
  }
  return out;
}

// NFR-USE-004, TYRE-460: one rule on every element, because a scroll
// container ends the touch-action walk, so a rule on a capture root never
// reaches a tread cell inside the sheet body.
describe("touch-action", () => {
  it("sets touch-action once, in base.css, on every element", () => {
    expect(touchActions()).toEqual([
      { file: "/src/ui/base.css", selectors: ["*"], value: "manipulation" },
    ]);
  });

  const noop = vi.fn();
  const tappables: [string, () => HTMLElement][] = [
    [
      "a position tile",
      () => {
        render(
          <TyreTile numberText="1" valueText="9mm" badgeText="OK" condition="ok" onClick={noop} />,
        );
        return screen.getByRole("button");
      },
    ],
    [
      "a tread cell",
      () => {
        render(<TreadReadings readings={["13", ""]} governingIndex={null} onSelect={noop} />);
        return screen.getByRole("button", { name: "Tread reading 1 of 2" });
      },
    ],
    [
      "a keypad key",
      () => {
        render(<Keypad onKey={noop} goLabel="Next" />);
        return screen.getByRole("button", { name: "Delete" });
      },
    ],
    [
      "a rig tile checkbox",
      () => {
        render(<Checkbox label="Spare checked" variant="card" />);
        return screen.getByRole("checkbox", { name: "Spare checked" });
      },
    ],
  ];

  it.each(tappables)("covers %s", (_name, mount) => {
    const found = touchActions();
    expect(found).toHaveLength(1);
    const selector = found[0].selectors.join(", ");
    const el = mount();
    expect(el.matches(selector)).toBe(true);
    const label = el.closest("label");
    if (label) expect(label.matches(selector)).toBe(true);
  });
});
