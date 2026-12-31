import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { TreadText, type TreadTextProps } from "./TreadText";

function drawn(props: TreadTextProps) {
  const { container, unmount } = render(<TreadText {...props} />);
  const line = container.textContent;
  const bold = [...container.querySelectorAll("strong")].map((el) => el.textContent);
  unmount();
  return { line, bold };
}

describe("TreadText", () => {
  it("names the three from the outside in, whichever side of the truck the tyre is on", () => {
    const lowestInside = {
      line: "Outer 5.0, centre 4.0, inner 2.0 mm lowest",
      bold: ["inner 2.0"],
    };
    expect(drawn({ treadsMm: [5, 4, 2], governingIndex: 2, side: "left" })).toEqual(lowestInside);
    expect(drawn({ treadsMm: [2, 4, 5], governingIndex: 0, side: "right" })).toEqual(lowestInside);
  });

  it("numbers the three in the order they were read where no side is given, and says they are the tread", () => {
    expect(drawn({ treadsMm: [10.5, 4, 12], governingIndex: 1 })).toEqual({
      line: "Tread Reading 1: 10.5, Reading 2: 4.0 lowest, Reading 3: 12.0 mm",
      bold: ["2: 4.0"],
    });
  });

  it("leaves the word out where the title above already says it", () => {
    expect(
      drawn({ treadsMm: [10.5, 4, 12], governingIndex: 1, underTreadTitle: true }).line,
    ).toEqual("Reading 1: 10.5, Reading 2: 4.0 lowest, Reading 3: 12.0 mm");
  });

  it("marks both when two are the lowest, and none when all three are the same", () => {
    expect(drawn({ treadsMm: [5, 4, 4], governingIndex: 1, side: "left" })).toEqual({
      line: "Outer 5.0, centre 4.0 lowest, inner 4.0 mm lowest",
      bold: ["centre 4.0", "inner 4.0"],
    });
    expect(drawn({ treadsMm: [4, 4, 4], governingIndex: 0, side: "left" })).toEqual({
      line: "Outer 4.0, centre 4.0, inner 4.0 mm",
      bold: [],
    });
  });

  it("gives a tyre that was read in one place its figure alone", () => {
    expect(drawn({ treadsMm: [5], governingIndex: 0 })).toEqual({ line: "5.0 mm", bold: [] });
  });

  it("draws nothing to press", () => {
    render(<TreadText treadsMm={[5, 4, 2]} governingIndex={2} side="left" />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
