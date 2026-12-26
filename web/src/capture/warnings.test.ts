import { describe, expect, it } from "vitest";

import type { CaptureConfig, CapturePosition } from "./captureContext";
import {
  governingTread,
  isComplete,
  positionWarnings,
  severityFor,
  treadsRead,
  widthSpread,
} from "./warnings";
import { unitLabels } from "../units/units";

const config: CaptureConfig = {
  treadReadingCount: 3,
  treadGranularityMm: 1.0,
  widthSpreadWarnMm: 4,
  odometerMaxDailyKm: 1600,
  wearRateAlertMultiple: 3,
  removalThresholdMm: 4.0,
  captureSpares: true,
};

const metric = unitLabels("KPA", "KM");

const steer: CapturePosition = {
  id: "p1",
  vehicleId: "v1",
  code: "1",
  sequence: 1,
  axleClass: "STEER",
  axleType: "FIXED",
  side: "LEFT",
  axleNumber: 1,
  isSpare: false,
  unitLabel: "Horse",
  tyreId: "t1",
  tyreCode: "BAC-04217",
  previousGoverningMm: 12,
  previousReadingAt: "2026-07-23T06:00:00Z",
  fitmentSincePrevious: false,
  targetKpa: 800,
  warnUnderPct: 10,
  criticalUnderPct: 20,
  warnOverPct: 10,
  criticalOverPct: 20,
};

const spare: CapturePosition = {
  ...steer,
  id: "p27",
  code: "S",
  isSpare: true,
  axleClass: "SPARE",
  side: null,
  axleNumber: null,
  targetKpa: null,
  warnUnderPct: null,
  criticalUnderPct: null,
  warnOverPct: null,
  criticalOverPct: null,
};

const codes = (ws: { code: string }[]) => ws.map((w) => w.code).sort();

describe("governingTread", () => {
  it("is the minimum of the width-wise readings", () => {
    expect(governingTread([7.4, 7.1, 6.9])).toBe(6.9);
  });

  it("is null until every reading is entered", () => {
    expect(governingTread([7.4, null, 6.9])).toBeNull();
  });
});

describe("widthSpread", () => {
  it("is max minus min (BR-ANL-007)", () => {
    expect(widthSpread([15, 11, 15])).toBe(4);
  });

  it("is exact at tenths", () => {
    expect(widthSpread([15.3, 12, 13])).toBe(3.3);
  });
});

describe("positionWarnings", () => {
  it("raises nothing on a healthy position", () => {
    const w = positionWarnings({ treads: [12, 12, 13], pressureKpa: 800 }, steer, config, metric);
    expect(w).toEqual([]);
  });

  it("warns at the removal threshold, not one below it", () => {
    const w = positionWarnings({ treads: [4, 5, 6], pressureKpa: 800 }, steer, config, metric);
    expect(codes(w)).toContain("FR-INS-036");
  });

  it("does not warn just above the threshold", () => {
    const w = positionWarnings({ treads: [5, 5, 6], pressureKpa: 800 }, steer, config, metric);
    expect(codes(w)).not.toContain("FR-INS-036");
  });

  it("warns at the configured spread and names it", () => {
    const w = positionWarnings({ treads: [15, 10, 15], pressureKpa: 800 }, steer, config, metric);
    const spread = w.find((x) => x.code === "FR-INS-041");
    expect(spread?.message).toBe("5mm difference across this tyre.");
  });

  it("warns at the configured spread at tenths", () => {
    const tenths = { ...config, treadGranularityMm: 0.1 };
    const w = positionWarnings({ treads: [4.6, 0.6, 2], pressureKpa: 800 }, steer, tenths, metric);
    expect(w.find((x) => x.code === "FR-INS-041")?.enteredValue).toBe("4");
  });

  it("warns on a pressure outside the correct band", () => {
    const w = positionWarnings({ treads: [12, 12, 13], pressureKpa: 700 }, steer, config, metric);
    expect(codes(w)).toContain("FR-INS-037");
  });

  it("escalates to a confirmation instead of stacking two pressure warnings", () => {
    const w = positionWarnings({ treads: [12, 12, 13], pressureKpa: 600 }, steer, config, metric);
    expect(codes(w)).toContain("FR-INS-031a");
    expect(codes(w)).not.toContain("FR-INS-037");
    expect(w.find((x) => x.code === "FR-INS-031a")?.requiresConfirmation).toBe(true);
  });

  // As floats, 930 against 1000 is -7.000000000000001% and 1161 against 900 is
  // 28.999999999999996%, so a plain float comparison gets both edges wrong.
  it("meets the strict under edge as the database does", () => {
    const at7 = { ...steer, targetKpa: 1000, criticalUnderPct: 7, warnUnderPct: 5 };
    const w = positionWarnings({ treads: [12, 12, 13], pressureKpa: 930 }, at7, config, metric);
    expect(codes(w)).toEqual(["FR-INS-037"]);
  });

  it("meets the inclusive over edge as the database does", () => {
    const at29 = { ...steer, targetKpa: 900, criticalOverPct: 29 };
    const w = positionWarnings({ treads: [12, 12, 13], pressureKpa: 1161 }, at29, config, metric);
    expect(codes(w)).toEqual(["FR-INS-031a"]);
  });

  it("never raises a pressure warning on a spare", () => {
    const w = positionWarnings({ treads: [12, 12, 13], pressureKpa: 200 }, spare, config, metric);
    expect(codes(w)).toEqual([]);
  });

  it("still raises the tread warning on a spare", () => {
    const w = positionWarnings({ treads: [3, 4, 4], pressureKpa: 200 }, spare, config, metric);
    expect(codes(w)).toEqual(["FR-INS-036"]);
  });

  it("raises nothing until the position is complete", () => {
    const w = positionWarnings(
      { treads: [3, null, null], pressureKpa: null },
      steer,
      config,
      metric,
    );
    expect(w).toEqual([]);
  });

  it("raises the tread warning as soon as the treads are read, with no pressure", () => {
    const w = positionWarnings({ treads: [3, 4, 4], pressureKpa: null }, steer, config, metric);
    expect(codes(w)).toEqual(["FR-INS-036"]);
  });

  it("bands no pressure when no pressure was taken", () => {
    const w = positionWarnings({ treads: [12, 12, 13], pressureKpa: null }, steer, config, metric);
    expect(w).toEqual([]);
  });

  it("carries the entered value that provoked it", () => {
    const w = positionWarnings({ treads: [4, 5, 6], pressureKpa: 800 }, steer, config, metric);
    expect(w.find((x) => x.code === "FR-INS-036")?.enteredValue).toBe("4");
  });

  it("at exactly -20% critical under (640 kPa) stays in warn band", () => {
    const w = positionWarnings({ treads: [12, 12, 13], pressureKpa: 640 }, steer, config, metric);
    expect(codes(w)).toContain("FR-INS-037");
    expect(codes(w)).not.toContain("FR-INS-031a");
  });

  it("just under -20% critical (639 kPa) escalates to confirmation", () => {
    const w = positionWarnings({ treads: [12, 12, 13], pressureKpa: 639 }, steer, config, metric);
    expect(codes(w)).toContain("FR-INS-031a");
    expect(codes(w)).not.toContain("FR-INS-037");
  });

  it("at exactly +10% warn over (880 kPa) stays in warn band", () => {
    const w = positionWarnings({ treads: [12, 12, 13], pressureKpa: 880 }, steer, config, metric);
    expect(codes(w)).toContain("FR-INS-037");
    expect(codes(w)).not.toContain("FR-INS-031a");
  });

  it("at exactly +20% critical over (960 kPa) escalates to confirmation", () => {
    const w = positionWarnings({ treads: [12, 12, 13], pressureKpa: 960 }, steer, config, metric);
    expect(codes(w)).toContain("FR-INS-031a");
    expect(codes(w)).not.toContain("FR-INS-037");
  });
});

describe("treadsRead and isComplete", () => {
  it("call a tread-complete position with no pressure read, but not finished", () => {
    const entry = { treads: [10, 10, 11], pressureKpa: null };
    expect(treadsRead(entry.treads)).toBe(true);
    expect(isComplete(entry, 3)).toBe(false);
  });

  it("agree that a half-entered position is neither", () => {
    const entry = { treads: [10, null, null], pressureKpa: null };
    expect(treadsRead(entry.treads)).toBe(false);
    expect(isComplete(entry, 3)).toBe(false);
  });

  it("do not call a position finished against a longer configured tread count", () => {
    expect(isComplete({ treads: [10, 10, 11], pressureKpa: 800 }, 4)).toBe(false);
  });
});

describe("severityFor", () => {
  it("is unmeasured until the treads have been read", () => {
    expect(severityFor([], false)).toBe("unmeasured");
  });

  it("is roadworthy when a complete position raised nothing", () => {
    expect(severityFor([], true)).toBe("roadworthy");
  });

  it("is below-removal whenever the tread rule fired", () => {
    const w = positionWarnings({ treads: [4, 5, 6], pressureKpa: 800 }, steer, config, metric);
    expect(severityFor(w, true)).toBe("below-removal");
  });

  it("is caution for any other warning", () => {
    const w = positionWarnings({ treads: [12, 12, 13], pressureKpa: 700 }, steer, config, metric);
    expect(severityFor(w, true)).toBe("caution");
  });
});

describe("pressure labels", () => {
  it("pressure labels follow the tenant's unit", () => {
    const w = positionWarnings(
      { treads: [12, 12, 13], pressureKpa: 700 },
      steer,
      config,
      unitLabels("XKPA", "KM"),
    );
    expect(w.find((x) => x.code === "FR-INS-037")?.message).toBe(
      "700 XKPA against the 800 XKPA target. Check the inflation before departure.",
    );
  });

  it("groups a four-digit pressure in the confirming warning", () => {
    const w = positionWarnings({ treads: [12, 12, 13], pressureKpa: 1100 }, steer, config, metric);
    expect(w.find((x) => x.code === "FR-INS-031a")?.message).toBe(
      "1,100 kPa against the 800 kPa target. Check the gauge and confirm.",
    );
  });

  it("groups a four-digit pressure and target in the warn-band warning", () => {
    const highTarget = { ...steer, targetKpa: 1000 };
    const w = positionWarnings(
      { treads: [12, 12, 13], pressureKpa: 1150 },
      highTarget,
      config,
      metric,
    );
    expect(w.find((x) => x.code === "FR-INS-037")?.message).toBe(
      "1,150 kPa against the 1,000 kPa target. Check the inflation before departure.",
    );
  });
});
