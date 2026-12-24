import { describe, expect, it } from "vitest";

import { openFitment, unit } from "@web/test/fixtures";
import { unitLabels } from "@web/units/units";
import {
  NOTHING_TYPED,
  takeOff,
  type TakeOffFacts,
  type TakeOffTyped,
} from "./takeOff";

const job = (facts: Partial<TakeOffFacts> = {}) =>
  takeOff({
    truck: unit(),
    position: "POS1",
    tyre: openFitment(),
    today: "2026-12-22",
    units: unitLabels("KPA", "KM"),
    ...facts,
  });

const typing = (typed: Partial<TakeOffTyped> = {}): TakeOffTyped => ({
  ...NOTHING_TYPED,
  reason: "Worn out",
  tread: "4.5",
  odometer: "125000",
  ...typed,
});

const faultOf = (
  typed: Partial<TakeOffTyped>,
  facts: Partial<TakeOffFacts> = {},
) => {
  const checked = job(facts).check(typing(typed));
  return "fault" in checked ? [checked.at, checked.fault] : null;
};

describe("what is missing before a tyre comes off", () => {
  it.each<[string, Partial<TakeOffTyped>, string, string]>([
    ["a reason", { reason: "" }, "reason", "Choose a reason."],
    ["the tread", { tread: "  " }, "tread", "Enter the tread."],
    [
      "the odometer, on a truck that has one",
      { odometer: "" },
      "odometer",
      "Enter the odometer: this unit needs a reading with every write.",
    ],
    [
      "an odometer in digits",
      { odometer: "125 000" },
      "odometer",
      "Enter the odometer in whole kilometres, digits only, no spaces, commas, decimal point or units.",
    ],
    [
      "an odometer no lower than at the fitting",
      { odometer: "99999" },
      "odometer",
      "The odometer cannot be below 100,000, the reading this tyre was fitted at.",
    ],
    [
      "why it is recorded late",
      { day: "2026-12-21" },
      "why",
      "Say why this movement is recorded for an earlier day.",
    ],
  ])("%s", (_, typed, at, fault) => {
    expect(faultOf(typed)).toEqual([at, fault]);
  });

  it("nothing, when a trailer has no odometer or the fitting recorded none", () => {
    expect(
      faultOf({ odometer: "" }, { truck: unit({ hasOdometer: false }) }),
    ).toBeNull();
    expect(
      faultOf(
        { odometer: "1" },
        { tyre: openFitment({ fittedOdometer: null }) },
      ),
    ).toBeNull();
    expect(faultOf({ odometer: "100000" })).toBeNull();
  });

  it("nothing, when the day named is the fleet's own today", () => {
    expect(faultOf({ day: "2026-12-22" })).toBeNull();
  });
});

describe("what is sent", () => {
  it("today, with no day named", () => {
    expect(job().check(typing({ tread: " 4.5 " }))).toEqual({
      body: { reason: "Worn out", treadMm: "4.5", odometer: 125000 },
    });
  });

  it("an earlier day, with why", () => {
    expect(
      job().check(typing({ day: "2026-12-21", why: " sheet was lost " })),
    ).toMatchObject({
      body: { occurredOn: "2026-12-21", backdateReason: "sheet was lost" },
    });
  });
});

describe("the server's no", () => {
  const checked = job().check(typing());
  const body = "body" in checked ? checked.body : null;
  const refusal = (code: string, said: string) => {
    const words = job().refusals?.[code];
    return typeof words === "function" ? words(body!, said) : words;
  };

  // One code, two meanings. Read by code alone, the second would tell a person
  // that a tyre still on the truck is off it.
  it("TY012 is already off, or a day before the tyre was fitted", () => {
    expect(refusal("TY012", "this fitment is already closed")).toEqual({
      fault: "TY001 is already off this truck.",
    });
    const early =
      "this tyre's last recorded movement is 01 Aug 2026; this one cannot predate it";
    expect(refusal("TY012", early)).toEqual({ fault: early, at: "day" });
  });

  it("TY014 asks why at its field, and says anything else in the server's words", () => {
    expect(
      refusal("TY014", "a movement recorded for an earlier day records why"),
    ).toEqual({
      fault: "Say why this movement is recorded for an earlier day.",
      at: "why",
    });
    const future =
      "a movement is recorded on or before today, never on a future date";
    expect(refusal("TY014", future)).toEqual({ fault: future });
  });
});
