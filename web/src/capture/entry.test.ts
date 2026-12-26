import { describe, expect, it } from "vitest";

import { applyKey, newEntryState } from "./entry";
import type { EntryOptions, EntryState } from "./entry";

const whole: EntryOptions = { treadReadingCount: 3, granularityMm: 1.0 };
const tenths: EntryOptions = { treadReadingCount: 3, granularityMm: 0.1 };
const halves: EntryOptions = { treadReadingCount: 3, granularityMm: 0.5 };

const PRESSURE_FIELD = 3;

function type(start: EntryState, digits: string, opts: EntryOptions) {
  return digits.split("").reduce(
    (acc, d) => {
      const r = applyKey(acc.state, { type: "digit", digit: d }, opts);
      return { state: r.state, settled: r.settled };
    },
    { state: start, settled: false },
  );
}

describe("applyKey at whole-millimetre granularity", () => {
  it("accumulates digits into the focused field", () => {
    const { state } = type(newEntryState(3), "13", whole);
    expect(state.treads[0]).toBe(13);
  });

  it("settles a first digit that cannot grow", () => {
    const r = applyKey(newEntryState(3), { type: "digit", digit: "7" }, whole);
    expect(r.state.treads[0]).toBe(7);
    expect(r.settled).toBe(true);
  });

  it("waits on a first digit that can still grow", () => {
    const r = applyKey(newEntryState(3), { type: "digit", digit: "1" }, whole);
    expect(r.state.treads[0]).toBe(1);
    expect(r.settled).toBe(false);
  });

  it.each([
    ["whole", whole],
    ["halves", halves],
    ["tenths", tenths],
  ])("waits on a lone 0 at %s", (_, opts) => {
    const r = applyKey(newEntryState(3), { type: "digit", digit: "0" }, opts);
    expect(r.state.treads[0]).toBe(0);
    expect(r.settled).toBe(false);
  });

  it("reads a 0 and the digits after it as one reading", () => {
    expect(type(newEntryState(3), "011", whole).state.treads).toEqual([11, null, null]);
    expect(type(newEntryState(3), "07", tenths).state.treads).toEqual([0.7, null, null]);
  });

  it("waits on a 0 the ceiling restarted on", () => {
    const eight = applyKey(newEntryState(3), { type: "digit", digit: "8" }, whole);
    expect(eight.settled).toBe(true);
    const r = applyKey(eight.state, { type: "digit", digit: "0" }, whole);
    expect(r.state.treads[0]).toBe(0);
    expect(r.settled).toBe(false);
  });

  it("waits on a 0 typed after a half", () => {
    const twelve = type(newEntryState(3), "12", halves).state;
    const half = applyKey(twelve, { type: "half" }, halves);
    expect(half.settled).toBe(true);
    const r = applyKey(half.state, { type: "digit", digit: "0" }, halves);
    expect(r.state.treads[0]).toBe(0);
    expect(r.settled).toBe(false);
  });

  it("waits on a 0 typed after a half that reached back", () => {
    const twelve = type(newEntryState(3), "12", halves).state;
    const moved = applyKey(twelve, { type: "next" }, halves).state;
    const half = applyKey(moved, { type: "half" }, halves).state;
    const r = applyKey(half, { type: "digit", digit: "0" }, halves);
    expect(r.state.treads).toEqual([12.5, 0, null]);
    expect(r.settled).toBe(false);
  });

  it("settles once a second digit lands", () => {
    const { settled, state } = type(newEntryState(3), "13", whole);
    expect(state.treads[0]).toBe(13);
    expect(settled).toBe(true);
  });

  it("restarts rather than accepting a value past the ceiling", () => {
    const { state } = type(newEntryState(3), "39", whole);
    expect(state.treads[0]).toBe(9);
  });

  it("moves to the next field on next from a filled one, and to pressure after the last tread", () => {
    let s = applyKey(type(newEntryState(3), "1", whole).state, { type: "next" }, whole).state;
    expect(s.field).toBe(1);
    s = applyKey(type(s, "2", whole).state, { type: "next" }, whole).state;
    s = applyKey(type(s, "3", whole).state, { type: "next" }, whole).state;
    expect(s.field).toBe(PRESSURE_FIELD);
  });

  it("clears the focused field on delete and stays put", () => {
    const { state } = type(newEntryState(3), "13", whole);
    const r = applyKey(state, { type: "delete" }, whole);
    expect(r.state.treads[0]).toBeNull();
    expect(r.state.field).toBe(0);
  });

  it("focuses a field directly", () => {
    const r = applyKey(newEntryState(3), { type: "focus", field: 2 }, whole);
    expect(r.state.field).toBe(2);
  });

  it("settles on 35mm at the ceiling without overflow", () => {
    const { state, settled } = type(newEntryState(3), "35", whole);
    expect(state.treads[0]).toBe(35);
    expect(settled).toBe(true);
  });

  it("restarts on 36mm just over the ceiling and settles on the restart", () => {
    const { state, settled } = type(newEntryState(3), "36", whole);
    expect(state.treads[0]).toBe(6);
    expect(settled).toBe(true);
  });

  it("does not advance the field past pressure on next", () => {
    const atPressure = { ...newEntryState(3), treads: [12, 12, 12], field: PRESSURE_FIELD };
    const r = applyKey(atPressure, { type: "next" }, whole);
    expect(r.state.field).toBe(PRESSURE_FIELD);
  });

  it("moves from pressure to the first empty tread, keeping the pressure", () => {
    const unfinished = { ...newEntryState(3), treads: [12, null, 13], field: PRESSURE_FIELD };
    const typed = type(unfinished, "850", whole).state;
    const moved = applyKey(typed, { type: "next" }, whole).state;
    expect(moved.field).toBe(1);
    const after = type(moved, "12", whole).state;
    expect(after.treads).toEqual([12, 12, 13]);
    expect(after.pressureKpa).toBe(850);
  });
});

describe("Next on an empty box (TYRE-491, the owner's answer 2)", () => {
  it("stays on an empty tread and changes nothing", () => {
    const s = newEntryState(3);
    const r = applyKey(s, { type: "next" }, whole);
    expect(r.state).toBe(s);
    expect(r.stayed).toBe(true);
    expect(r.settled).toBe(false);
  });

  it("stays on an empty pressure once every tread is filled", () => {
    const atPressure = { ...newEntryState(3), treads: [12, 12, 12], field: PRESSURE_FIELD };
    const r = applyKey(atPressure, { type: "next" }, whole);
    expect(r.state).toBe(atPressure);
    expect(r.stayed).toBe(true);
  });

  it("goes from an empty pressure to an empty tread, as before", () => {
    const s = { ...newEntryState(3), treads: [12, null, 13], field: PRESSURE_FIELD };
    const r = applyKey(s, { type: "next" }, whole);
    expect(r.state.field).toBe(1);
    expect(r.stayed).toBeFalsy();
  });

  it("does not stay on a filled box", () => {
    const r = applyKey(type(newEntryState(3), "4", whole).state, { type: "next" }, whole);
    expect(r.state.field).toBe(1);
    expect(r.stayed).toBeFalsy();
    const done = {
      ...newEntryState(3),
      treads: [12, 12, 12],
      pressureKpa: 800,
      field: PRESSURE_FIELD,
    };
    expect(applyKey(done, { type: "next" }, whole).stayed).toBeFalsy();
  });

  it("a stay keeps the reach-back armed, so a half still finds the reading the keypad left", () => {
    const moved = applyKey(
      type(newEntryState(3), "13", halves).state,
      { type: "next" },
      halves,
    ).state;
    const stay = applyKey(moved, { type: "next" }, halves);
    expect(stay.state).toBe(moved);
    expect(stay.stayed).toBe(true);
    const r = applyKey(stay.state, { type: "half" }, halves);
    expect(r.state.treads).toEqual([13.5, null, null]);
    expect(r.state.field).toBe(1);
  });
});

describe("applyKey on the pressure field", () => {
  const atPressure = () => ({ ...newEntryState(3), field: PRESSURE_FIELD });

  it("accepts three digits and settles when a fourth would exceed 1200 kPa", () => {
    const { state, settled } = type(atPressure(), "800", whole);
    expect(state.pressureKpa).toBe(800);
    expect(settled).toBe(true);
  });

  it("waits for a fourth digit where one is still possible", () => {
    const { state, settled } = type(atPressure(), "120", whole);
    expect(state.pressureKpa).toBe(120);
    expect(settled).toBe(false);
  });

  it("does not settle a lone 0", () => {
    const { state, settled } = type(atPressure(), "0", whole);
    expect(state.pressureKpa).toBe(0);
    expect(settled).toBe(false);
  });

  it("accepts the four-digit value", () => {
    const { state } = type(atPressure(), "1000", whole);
    expect(state.pressureKpa).toBe(1000);
  });

  it("reaches 1200 kPa exactly and settles on the fourth digit", () => {
    const { state, settled } = type(atPressure(), "1200", whole);
    expect(state.pressureKpa).toBe(1200);
    expect(settled).toBe(true);
  });

  it("restarts on 1201 kPa just over the ceiling", () => {
    const { state } = type(atPressure(), "1201", whole);
    expect(state.pressureKpa).toBe(1);
  });
});

describe("applyKey at other granularities (FR-CFG-027)", () => {
  it("reads the final digit as tenths", () => {
    const { state } = type(newEntryState(3), "134", tenths);
    expect(state.treads[0]).toBeCloseTo(13.4);
  });

  it("settles when a further tenth digit would pass the ceiling", () => {
    const { settled, state } = type(newEntryState(3), "45", tenths);
    expect(state.treads[0]).toBeCloseTo(4.5);
    expect(settled).toBe(true);
  });

  it("adds a half and settles", () => {
    const { state } = type(newEntryState(3), "13", halves);
    const r = applyKey(state, { type: "half" }, halves);
    expect(r.state.treads[0]).toBeCloseTo(13.5);
    expect(r.settled).toBe(true);
  });

  it("ignores the half key where the granularity has no halves", () => {
    const { state } = type(newEntryState(3), "13", whole);
    const r = applyKey(state, { type: "half" }, whole);
    expect(r.state.treads[0]).toBe(13);
  });

  it("ignores the half key on an empty tread field", () => {
    const r = applyKey(newEntryState(3), { type: "half" }, halves);
    expect(r.state.treads[0]).toBeNull();
    expect(r.settled).toBe(false);
  });

  it("ignores the half key while focused on the pressure field", () => {
    const atPressure = { ...newEntryState(3), field: PRESSURE_FIELD };
    const r = applyKey(atPressure, { type: "half" }, halves);
    expect(r.state).toBe(atPressure);
    expect(r.settled).toBe(false);
  });
});

describe("the half key straight after the keypad moves on", () => {
  const thirteenThenNext = (opts: EntryOptions) =>
    applyKey(type(newEntryState(3), "13", opts).state, { type: "next" }, opts).state;

  it("adds the half to the cell it left", () => {
    const r = applyKey(thirteenThenNext(halves), { type: "half" }, halves);
    expect(r.state.treads).toEqual([13.5, null, null]);
    expect(r.state.field).toBe(1);
    expect(r.settled).toBe(false);
  });

  it("adds the half to a lone 0", () => {
    const zero = applyKey(newEntryState(3), { type: "digit", digit: "0" }, halves);
    const r = applyKey(zero.state, { type: "half" }, halves);
    expect(r.state.treads).toEqual([0.5, null, null]);
    expect(r.settled).toBe(true);
  });

  it("adds it to the new cell once a digit lands there", () => {
    const typed = applyKey(thirteenThenNext(halves), { type: "digit", digit: "1" }, halves).state;
    const r = applyKey(typed, { type: "half" }, halves);
    expect(r.state.treads).toEqual([13, 1.5, null]);
  });

  it("does not reach back after a tap on another cell", () => {
    const tapped = applyKey(thirteenThenNext(halves), { type: "focus", field: 2 }, halves).state;
    const r = applyKey(tapped, { type: "half" }, halves);
    expect(r.state.treads).toEqual([13, null, null]);
  });

  it("does not reach back after a delete", () => {
    const cleared = applyKey(thirteenThenNext(halves), { type: "delete" }, halves).state;
    const r = applyKey(cleared, { type: "half" }, halves);
    expect(r.state.treads).toEqual([13, null, null]);
  });

  it("adds it to the last tread when the keypad moved on to pressure", () => {
    let s = applyKey(newEntryState(3), { type: "focus", field: 2 }, halves).state;
    s = applyKey(type(s, "13", halves).state, { type: "next" }, halves).state;
    expect(s.field).toBe(3);
    const r = applyKey(s, { type: "half" }, halves);
    expect(r.state.treads).toEqual([null, null, 13.5]);
    expect(r.state.pressureKpa).toBeNull();
    expect(r.state.field).toBe(3);
    expect(r.settled).toBe(false);
  });

  it.each([
    ["1.0", whole],
    ["0.1", tenths],
  ])("changes nothing at %s mm", (_, opts) => {
    const before = thirteenThenNext(opts);
    const r = applyKey(before, { type: "half" }, opts);
    expect(r.state.treads).toEqual(before.treads);
    expect(r.state.field).toBe(1);
  });

  it("leaves a cell that already holds its half", () => {
    const halved = applyKey(type(newEntryState(3), "13", halves).state, { type: "half" }, halves);
    const moved = applyKey(halved.state, { type: "next" }, halves).state;
    const r = applyKey(moved, { type: "half" }, halves);
    expect(r.state.treads).toEqual([13.5, null, null]);
    expect(r.state.field).toBe(1);
    expect(r.settled).toBe(false);
  });

  const reopened = () => ({ ...newEntryState(3), treads: [12, 12, 12], pressureKpa: 800 });

  it("reaches back over a cell that already holds a reading", () => {
    const moved = applyKey(type(reopened(), "13", halves).state, { type: "next" }, halves).state;
    const r = applyKey(moved, { type: "half" }, halves);
    expect(r.state.treads).toEqual([13.5, 12, 12]);
    expect(r.state.field).toBe(1);
    expect(r.settled).toBe(false);
  });

  it("keeps a second half on the cell it left", () => {
    const moved = applyKey(type(reopened(), "13", halves).state, { type: "next" }, halves).state;
    const once = applyKey(moved, { type: "half" }, halves).state;
    const r = applyKey(once, { type: "half" }, halves);
    expect(r.state.treads).toEqual([13.5, 12, 12]);
    expect(r.state.field).toBe(1);
    expect(r.settled).toBe(false);
  });

  it("adds it to that cell once the driver taps it", () => {
    const moved = applyKey(type(reopened(), "13", halves).state, { type: "next" }, halves).state;
    const tapped = applyKey(moved, { type: "focus", field: 1 }, halves).state;
    const r = applyKey(tapped, { type: "half" }, halves);
    expect(r.state.treads).toEqual([13, 12.5, 12]);
  });

  it("does not reach back to a cell that was only tapped", () => {
    const tapped = applyKey(reopened(), { type: "focus", field: 0 }, halves).state;
    const moved = applyKey(tapped, { type: "next" }, halves).state;
    const r = applyKey(moved, { type: "half" }, halves);
    expect(r.state.treads).toEqual([12, 12.5, 12]);
    expect(r.settled).toBe(true);
  });

  it("a Next on a cell tapped and cleared stays, so no half can reach back past it", () => {
    let s = applyKey(reopened(), { type: "focus", field: 0 }, halves).state;
    s = applyKey(s, { type: "delete" }, halves).state;
    const stay = applyKey(s, { type: "next" }, halves);
    expect(stay.stayed).toBe(true);
    expect(stay.state.field).toBe(0);
    expect(applyKey(stay.state, { type: "half" }, halves).state.treads).toEqual([null, 12, 12]);
  });

  it("a Next on a cell typed into and then cleared stays, so no half can reach back past it", () => {
    let s = applyKey(reopened(), { type: "digit", digit: "1" }, halves).state;
    s = applyKey(s, { type: "delete" }, halves).state;
    const stay = applyKey(s, { type: "next" }, halves);
    expect(stay.stayed).toBe(true);
    expect(stay.state.field).toBe(0);
    expect(applyKey(stay.state, { type: "half" }, halves).state.treads).toEqual([null, 12, 12]);
  });

  it("reaches back to a cell halved on this visit", () => {
    const start = { ...reopened(), treads: [13, 12, 12] };
    const halved = applyKey(start, { type: "half" }, halves).state;
    const moved = applyKey(halved, { type: "next" }, halves).state;
    const r = applyKey(moved, { type: "half" }, halves);
    expect(r.state.treads).toEqual([13.5, 12, 12]);
    expect(r.state.field).toBe(1);
    expect(r.settled).toBe(false);
  });
});

describe("the half key at the tread ceiling", () => {
  it("leaves 35 alone", () => {
    const r = applyKey(type(newEntryState(3), "35", halves).state, { type: "half" }, halves);
    expect(r.state.treads).toEqual([35, null, null]);
    expect(r.settled).toBe(false);
  });

  it("leaves 35 alone after the keypad moves on", () => {
    const moved = applyKey(type(newEntryState(3), "35", halves).state, { type: "next" }, halves);
    const r = applyKey(moved.state, { type: "half" }, halves);
    expect(r.state.treads).toEqual([35, null, null]);
    expect(r.state.field).toBe(1);
    expect(r.settled).toBe(false);
  });

  it("still adds the half to 34", () => {
    const r = applyKey(type(newEntryState(3), "34", halves).state, { type: "half" }, halves);
    expect(r.state.treads).toEqual([34.5, null, null]);
    expect(r.settled).toBe(true);
  });
});
