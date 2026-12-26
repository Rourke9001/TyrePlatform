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

function touchActions(files: Record<string, string> = sheets): Found[] {
  const out: Found[] = [];
  for (const [file, css] of Object.entries(files)) {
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

const isBase = (found: Found) =>
  found.file === "/src/ui/base.css" && found.selectors.join() === "*";

const base = () => touchActions().filter(isBase);

const keepsPinchZoom = (value: string) =>
  /^(?:manipulation|pan-[xy] pinch-zoom|pinch-zoom pan-[xy])$/.test(value);

describe("touch-action", () => {
  it("is manipulation on every element, from base.css", () => {
    expect(base().map((found) => found.value)).toEqual(["manipulation"]);
  });

  it("is never set to a value that stops pinch zoom or brings the double-tap wait back", () => {
    expect(touchActions().filter((found) => !keepsPinchZoom(found.value))).toEqual([]);
  });

  it.each(["none", "auto", "pan-x", "pan-y", "pinch-zoom", "manipulation !important", "inherit"])(
    "refuses a planted %s",
    (value) => {
      const [planted] = touchActions({ "/src/x.css": `.x { touch-action: ${value}; }` });
      expect(keepsPinchZoom(planted.value)).toBe(false);
    },
  );

  it.each(["manipulation", "pan-x pinch-zoom", "pan-y pinch-zoom"])("allows %s", (value) => {
    expect(keepsPinchZoom(value)).toBe(true);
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
    const selector = base()[0].selectors.join(", ");
    const el = mount();
    expect(el.matches(selector)).toBe(true);
    const label = el.closest("label");
    if (label) expect(label.matches(selector)).toBe(true);
  });
});
