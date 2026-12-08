import { describe, expect, it } from "vitest";

import { fleetTyresFitted, unitTyresFitted } from "./tyresFitted.view";

describe("unitTyresFitted", () => {
  it("says how many of the unit's positions hold a tyre", () => {
    expect(unitTyresFitted(14, 18)).toBe("Tyres fitted 14 of 18");
  });

  it("groups thousands with a comma", () => {
    expect(unitTyresFitted(1234, 1520)).toBe("Tyres fitted 1,234 of 1,520");
  });

  // FR-TYR-034, U277: a unit the view does not count shows nothing.
  it("says nothing for a unit that is not counted", () => {
    expect(unitTyresFitted(null, null)).toBeNull();
  });

  // app.pct_fitted is NULL with no position expected; the row is never "0 of 0".
  it("says nothing for a counted unit whose configuration has no position", () => {
    expect(unitTyresFitted(0, 0)).toBeNull();
  });

  it("still names a counted unit with no tyre fitted yet", () => {
    expect(unitTyresFitted(0, 18)).toBe("Tyres fitted 0 of 18");
  });
});

describe("fleetTyresFitted", () => {
  it("gives the fleet's figure with the server's percentage", () => {
    expect(
      fleetTyresFitted({ unitCount: 30, positionsExpected: 520, tyresFitted: 412, pctFitted: 79 }),
    ).toBe("Tyres fitted 412 of 520 (79%)");
  });

  it("groups thousands with a comma", () => {
    expect(
      fleetTyresFitted({
        unitCount: 90,
        positionsExpected: 1520,
        tyresFitted: 1412,
        pctFitted: 92,
      }),
    ).toBe("Tyres fitted 1,412 of 1,520 (92%)");
  });

  // D8: nothing counted in scope is no line, never "0 of 0".
  it("says nothing when no position is expected", () => {
    expect(
      fleetTyresFitted({ unitCount: 0, positionsExpected: 0, tyresFitted: 0, pctFitted: null }),
    ).toBeNull();
  });
});
