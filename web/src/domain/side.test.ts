import { describe, expect, it } from "vitest";

import { diagramSide, TREAD_POSITIONS } from "./side";

describe("TREAD_POSITIONS", () => {
  it("runs from the outside of the vehicle on the left, and mirrors it on the right", () => {
    expect(TREAD_POSITIONS.left).toEqual(["OUTER", "CENTRE", "INNER"]);
    expect(TREAD_POSITIONS.right).toEqual([...TREAD_POSITIONS.left].reverse());
  });
});

describe("diagramSide", () => {
  it("maps the wire's two sides and leaves anything else unset", () => {
    expect(diagramSide("LEFT")).toBe("left");
    expect(diagramSide("RIGHT")).toBe("right");
    expect(diagramSide(null)).toBeUndefined();
    expect(diagramSide("MIDDLE")).toBeUndefined();
  });
});
