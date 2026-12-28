import { describe, expect, it } from "vitest";

import type { PositionState } from "./condition.view";
import { diagramUnit, odometerReadingText, operatingGroupChoices } from "./unit.view";
import { openFitment, unit, unitPosition } from "../../test/fixtures";

const UNIT = unit({
  id: "u9",
  fleetNumber: "HORSE-1",
  positions: [
    unitPosition({
      id: "r-out",
      code: "8",
      axleNumber: 3,
      side: "RIGHT",
      slot: "OUTER",
      sequence: 8,
    }),
    unitPosition({
      id: "l-in",
      code: "6",
      axleNumber: 3,
      side: "LEFT",
      slot: "INNER",
      sequence: 6,
    }),
    unitPosition({
      id: "r-in",
      code: "7",
      axleNumber: 3,
      side: "RIGHT",
      slot: "INNER",
      sequence: 7,
    }),
    unitPosition({
      id: "l-out",
      code: "5",
      axleNumber: 3,
      side: "LEFT",
      slot: "OUTER",
      sequence: 5,
      fitment: openFitment({ displayCode: "TY100" }),
    }),
    unitPosition({
      id: "s-r",
      code: "2",
      axleNumber: 1,
      side: "RIGHT",
      slot: "SINGLE",
      sequence: 2,
    }),
    unitPosition({
      id: "s-l",
      code: "1",
      axleNumber: 1,
      side: "LEFT",
      slot: "SINGLE",
      sequence: 1,
    }),
    unitPosition({
      id: "sp",
      code: "S1",
      axleNumber: null,
      side: null,
      slot: null,
      axleClass: "SPARE",
      isSpare: true,
      sequence: 9,
    }),
  ],
});

describe("the vehicle screen's diagram", () => {
  it("orders each axle across the vehicle, axles ascending, and keeps spares apart", () => {
    const drawn = diagramUnit(UNIT);

    expect(drawn.axles.map((a) => a.positions.map((p) => p.id))).toEqual([
      ["s-l", "s-r"],
      ["l-out", "l-in", "r-in", "r-out"],
    ]);
    expect(drawn.spares?.map((p) => p.id)).toEqual(["sp"]);
  });

  it("labels each tile by the position's code and names it by its occupant", () => {
    const tiles = diagramUnit(UNIT).axles.flatMap((a) => a.positions);
    const outer = tiles.find((p) => p.id === "l-out");
    const inner = tiles.find((p) => p.id === "l-in");

    expect(outer).toMatchObject({
      label: "5",
      valueText: "TY100",
      ariaLabel: "Position 5: TY100",
      dataPositionId: "l-out",
    });
    expect(inner).toMatchObject({ label: "6", valueText: "empty", ariaLabel: "Position 6: empty" });
  });

  it("names each axle and the spares as groups", () => {
    const drawn = diagramUnit(UNIT);

    expect(drawn.axles.map((a) => a.ariaLabel)).toEqual(["Axle 1", "Axle 3"]);
    expect(drawn.sparesAriaLabel).toBe("Spares");
  });

  it("carries the wire's side onto each tile, and leaves an unknown one unset", () => {
    const drawn = diagramUnit(UNIT);
    const sideOf = (id: string) =>
      [...drawn.axles.flatMap((a) => a.positions), ...(drawn.spares ?? [])].find((p) => p.id === id)
        ?.side;

    expect(sideOf("l-out")).toBe("left");
    expect(sideOf("r-in")).toBe("right");
    expect(sideOf("sp")).toBeUndefined();

    const odd = diagramUnit(
      unit({ positions: [unitPosition({ id: "m", side: "MIDDLE" }), unitPosition({ id: "n" })] }),
    );
    expect(odd.axles[0].positions.map((p) => p.side)).toEqual([undefined, "left"]);
  });

  it("gives no tile a condition", () => {
    const drawn = diagramUnit(UNIT);
    const tiles = [...drawn.axles.flatMap((a) => a.positions), ...(drawn.spares ?? [])];

    expect(tiles).toHaveLength(UNIT.positions.length);
    for (const tile of tiles) expect(tile.condition).toBeUndefined();
  });
});

describe("the diagram with condition per position", () => {
  const tileOf = (states: Map<string, PositionState>, id: string) =>
    diagramUnit(UNIT, states)
      .axles.flatMap((a) => a.positions)
      .find((p) => p.id === id);

  it("sets a judged tile's condition, its badge and the word in its name", () => {
    const states = new Map<string, PositionState>([
      [
        "l-out",
        { condition: "limit", why: "read", note: null, reading: null, exceptions: [], marks: [] },
      ],
    ]);
    expect(tileOf(states, "l-out")).toMatchObject({
      condition: "limit",
      badgeText: "Critical",
      stale: false,
      ariaLabel: "Position 5: TY100, Critical",
    });
  });

  it.each([
    ["limit", "not-read", "Critical\nNot read", "Critical", true],
    ["ok", "other-tyre", "No exception\nNot read", "No exception", true],
    ["near", "absent", "Warning\nNo spare", "Warning", true],
    ["limit", "never", "Critical\nNot read", "Critical", true],
    ["ok", "read-elsewhere", "No exception", "No exception", false],
    ["unread", "not-read", "Not read", "Not read", false],
    ["unread", "fitted-since", "Not read", "Not read", false],
    ["nospare", "absent", "No spare", "No spare", false],
  ] as const)(
    "a tile %s that is %s says %s, and why in its name",
    (condition, why, badge, word, stale) => {
      const note = "Not read on 20 Nov 2026.";
      const states = new Map<string, PositionState>([
        ["l-out", { condition, why, note, reading: null, exceptions: [], marks: [] }],
      ]);
      expect(tileOf(states, "l-out")).toMatchObject({
        condition,
        badgeText: badge,
        stale,
        ariaLabel: `Position 5: TY100, ${word}. ${note}`,
      });
    },
  );

  it("leaves an empty position's tile as it was", () => {
    const states = new Map<string, PositionState>([
      [
        "l-in",
        { condition: null, why: "empty", note: null, reading: null, exceptions: [], marks: [] },
      ],
    ]);
    const tile = tileOf(states, "l-in");
    expect(tile?.condition).toBeUndefined();
    expect(tile?.badgeText).toBeUndefined();
    expect(tile?.ariaLabel).toBe("Position 6: empty");
  });
});

describe("operatingGroupChoices", () => {
  const EASTERN = { id: "g1", name: "Eastern" };
  const NORTHERN = { id: "g2", name: "Northern" };

  it("offers no field when the tenant has no group and the unit holds none", () => {
    expect(operatingGroupChoices([], null, null)).toBeNull();
  });

  it("offers None, then the groups in the order given", () => {
    expect(operatingGroupChoices([EASTERN, NORTHERN], null, null)).toEqual([
      { value: "", label: "None" },
      { value: "g1", label: "Eastern" },
      { value: "g2", label: "Northern" },
    ]);
  });

  it("keeps a retired group the unit holds, marked inactive", () => {
    expect(operatingGroupChoices([EASTERN], "g0", "Old routes")).toEqual([
      { value: "", label: "None" },
      { value: "g1", label: "Eastern" },
      { value: "g0", label: "Old routes (inactive)" },
    ]);
  });

  it("shows the field for a retired group even when the tenant has no active one", () => {
    expect(operatingGroupChoices([], "g0", "Old routes")).toEqual([
      { value: "", label: "None" },
      { value: "g0", label: "Old routes (inactive)" },
    ]);
  });

  it("marks nothing inactive when the held group is listed", () => {
    const choices = operatingGroupChoices([EASTERN], "g1", "Eastern") ?? [];
    expect(choices.some((c) => c.label.includes("(inactive)"))).toBe(false);
  });
});

describe("odometerReadingText", () => {
  it("reads a reading as its km, its day and where it came from", () => {
    expect(
      odometerReadingText(
        { readingDate: "2026-10-21", odometerKm: 412833, source: "INSPECTION" },
        () => "21 Oct 2026",
        "km",
      ),
    ).toBe("412,833 km on 21 Oct 2026, from an inspection");
  });
});
