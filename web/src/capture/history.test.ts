import { describe, expect, it } from "vitest";

import type { CaptureContext, CapturePosition } from "./captureContext";
import {
  historyWarnings,
  odometerRejection,
  odometerWarnings,
  projectedOdometerKm,
} from "./history";
import { unitLabels } from "../units/units";

const NOW = new Date("2026-08-25T06:00:00Z");
const metric = unitLabels("KPA", "KM");

const position: CapturePosition = {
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
  previousReadingAt: "2026-07-26T06:00:00Z",
  fitmentSincePrevious: false,
  targetKpa: 800,
  warnUnderPct: 10,
  criticalUnderPct: 20,
  warnOverPct: 10,
  criticalOverPct: 20,
};

const ctx: CaptureContext = {
  vehicleId: "v1",
  fleetNumber: "BAC039SP",
  registration: "BAC039SP",
  unitKind: "HORSE",
  lastOdometerKm: 412180,
  lastOdometerAt: "2026-08-19T06:00:00Z",
  lastOdometerAgeDays: 6,
  odometerBaseKm: 412180,
  odometerBaseAgeDays: 6,
  odometerCeilingKm: 421780,
  odometerProjectedKm: null,
  averageDailyKm: null,
  combination: null,
  positions: [position],
  config: {
    treadReadingCount: 3,
    treadGranularityMm: 1.0,
    widthSpreadWarnMm: 4,
    odometerMaxDailyKm: 1600,
    wearRateAlertMultiple: 3,
    removalThresholdMm: 4.0,
    captureSpares: true,
  },
  cohortWearRateMmPerMonth: { "STEER:FIXED": 0.8 },
};

const codes = (ws: { code: string }[]) => ws.map((w) => w.code);

describe("historyWarnings", () => {
  it("says nothing about a normal month's wear", () => {
    expect(historyWarnings({ treads: [11, 11, 12], pressureKpa: 800 }, position, ctx, NOW)).toEqual(
      [],
    );
  });

  it("warns when tread has increased with no fitment to explain it", () => {
    const w = historyWarnings({ treads: [14, 14, 15], pressureKpa: 800 }, position, ctx, NOW);
    expect(codes(w)).toContain("FR-INS-034");
    expect(w.find((x) => x.code === "FR-INS-034")?.requiresConfirmation).toBe(true);
  });

  it("stays silent when a fitment since the last reading explains the increase", () => {
    const fitted = { ...position, fitmentSincePrevious: true };
    const w = historyWarnings({ treads: [14, 14, 15], pressureKpa: 800 }, fitted, ctx, NOW);
    expect(codes(w)).not.toContain("FR-INS-034");
  });

  it("does not warn when tread is exactly equal to the previous reading", () => {
    const w = historyWarnings({ treads: [12, 12, 12], pressureKpa: 800 }, position, ctx, NOW);
    expect(codes(w)).not.toContain("FR-INS-034");
  });

  it("warns when tread is one mm deeper than the previous reading", () => {
    const w = historyWarnings({ treads: [13, 13, 13], pressureKpa: 800 }, position, ctx, NOW);
    expect(codes(w)).toContain("FR-INS-034");
  });

  it("warns when the implied wear rate exceeds the configured multiple", () => {
    const w = historyWarnings({ treads: [8, 8, 9], pressureKpa: 800 }, position, ctx, NOW);
    expect(codes(w)).toContain("FR-INS-035");
    expect(w.find((x) => x.code === "FR-INS-035")?.requiresConfirmation).toBe(true);
  });

  it("does not warn just under the multiple", () => {
    const w = historyWarnings({ treads: [10, 10, 11], pressureKpa: 800 }, position, ctx, NOW);
    expect(codes(w)).not.toContain("FR-INS-035");
  });

  it("does not warn when the implied wear rate exactly equals the trigger", () => {
    const exactlyOneMonthAgo = new Date(NOW.getTime() - 30.44 * 86_400_000);
    const adjustedPosition = { ...position, previousReadingAt: exactlyOneMonthAgo.toISOString() };

    const w = historyWarnings(
      { treads: [9.6, 9.6, 9.6], pressureKpa: 800 },
      adjustedPosition,
      ctx,
      NOW,
    );
    expect(codes(w)).not.toContain("FR-INS-035");
  });

  it("warns when the implied wear rate is just above the trigger", () => {
    const exactlyOneMonthAgo = new Date(NOW.getTime() - 30.44 * 86_400_000);
    const adjustedPosition = { ...position, previousReadingAt: exactlyOneMonthAgo.toISOString() };

    const w = historyWarnings(
      { treads: [9.5, 9.5, 9.5], pressureKpa: 800 },
      adjustedPosition,
      ctx,
      NOW,
    );
    expect(codes(w)).toContain("FR-INS-035");
  });

  it("asserts no wear rate where the cohort has none", () => {
    const lifting = { ...position, axleType: "LIFTING" };
    const w = historyWarnings({ treads: [1, 1, 2], pressureKpa: 800 }, lifting, ctx, NOW);
    expect(codes(w)).not.toContain("FR-INS-035");
  });

  it("computes no rate across a fitment", () => {
    const fitted = { ...position, fitmentSincePrevious: true };
    const w = historyWarnings({ treads: [1, 1, 2], pressureKpa: 800 }, fitted, ctx, NOW);
    expect(codes(w)).not.toContain("FR-INS-035");
  });

  it("says nothing about a position with no history", () => {
    const fresh = { ...position, previousGoverningMm: null, previousReadingAt: null };
    const w = historyWarnings({ treads: [1, 1, 2], pressureKpa: 800 }, fresh, ctx, NOW);
    expect(w).toEqual([]);
  });

  it("does not compute a wear rate when the previous reading timestamp equals now", () => {
    const sameTime = { ...position, previousReadingAt: NOW.toISOString() };
    const w = historyWarnings({ treads: [1, 1, 2], pressureKpa: 800 }, sameTime, ctx, NOW);
    expect(codes(w)).not.toContain("FR-INS-035");
  });

  it("does not compute a wear rate when the previous reading is in the future", () => {
    const futureTime = new Date(NOW.getTime() + 24 * 60 * 60 * 1000);
    const skewedPosition = { ...position, previousReadingAt: futureTime.toISOString() };
    const w = historyWarnings({ treads: [14, 14, 15], pressureKpa: 800 }, skewedPosition, ctx, NOW);
    expect(codes(w)).not.toContain("FR-INS-035");
  });
});

describe("odometerRejection", () => {
  it("refuses a reading below the last recorded one", () => {
    expect(odometerRejection(412000, ctx, metric)).toBe("Lower than the last recorded 412,180 km.");
  });

  it("accepts a reading above it", () => {
    expect(odometerRejection(500000, ctx, metric)).toBeNull();
  });

  it("accepts a reading exactly equal to the last recorded one", () => {
    expect(odometerRejection(412180, ctx, metric)).toBeNull();
  });

  it("accepts an absent odometer", () => {
    expect(odometerRejection(null, ctx, metric)).toBeNull();
  });
});

describe("odometerWarnings", () => {
  it("accepts a plausible distance", () => {
    expect(odometerWarnings(420000, ctx, metric)).toEqual([]);
  });

  it("warns and requires confirmation on an implausible daily distance", () => {
    const w = odometerWarnings(512180, ctx, metric);
    expect(codes(w)).toEqual(["FR-INS-033"]);
    expect(w[0].requiresConfirmation).toBe(true);
    expect(w[0].enteredValue).toBe("512180");
    expect(w[0].message).toBe(
      "That is about 16,667 km a day since the 412,180 km reading 6 days ago. Check the digits.",
    );
  });

  it("accepts the served maximum", () => {
    expect(odometerWarnings(421780, ctx, metric)).toEqual([]);
  });

  it("warns one km over the served maximum", () => {
    expect(codes(odometerWarnings(421781, ctx, metric))).toEqual(["FR-INS-033"]);
  });

  it("judges by the served maximum, not the configured rate", () => {
    expect(codes(odometerWarnings(416000, { ...ctx, odometerCeilingKm: 415000 }, metric))).toEqual([
      "FR-INS-033",
    ]);
    expect(odometerWarnings(425000, { ...ctx, odometerCeilingKm: 430000 }, metric)).toEqual([]);
  });

  it("says nothing when there is no earlier reading to divide from", () => {
    const fresh = {
      ...ctx,
      odometerBaseKm: null,
      odometerBaseAgeDays: null,
      odometerCeilingKm: null,
    };
    expect(odometerWarnings(999999, fresh, metric)).toEqual([]);
  });

  it("says nothing when the server sends no maximum", () => {
    expect(odometerWarnings(999999, { ...ctx, odometerCeilingKm: undefined }, metric)).toEqual([]);
  });

  it("says nothing when the server sends no base", () => {
    const unaged = { ...ctx, odometerBaseKm: undefined, odometerBaseAgeDays: undefined };
    expect(odometerWarnings(999999, unaged, metric)).toEqual([]);
  });

  it("divides from the last reading on an earlier day", () => {
    const today = {
      ...ctx,
      lastOdometerKm: 412680,
      lastOdometerAgeDays: 0,
      odometerBaseAgeDays: 1,
      odometerCeilingKm: 413780,
    };
    const w = odometerWarnings(413980, today, metric);
    expect(w[0]?.message).toBe(
      "That is about 1,800 km a day since the 412,180 km reading 1 day ago. Check the digits.",
    );
  });
});

describe("projectedOdometerKm", () => {
  it("offers the served projection", () => {
    expect(projectedOdometerKm({ ...ctx, odometerProjectedKm: 416180 })).toBe(416180);
  });

  it("offers nothing when the server projects nothing", () => {
    expect(projectedOdometerKm({ ...ctx, odometerProjectedKm: null })).toBeNull();
  });

  it("offers nothing from an API that sends no projection", () => {
    expect(
      projectedOdometerKm({ ...ctx, odometerProjectedKm: undefined, averageDailyKm: 900 }),
    ).toBeNull();
  });
});

describe("distance labels", () => {
  const xkm = unitLabels("KPA", "XKM");
  it("odometerRejection names the tenant's unit", () => {
    expect(odometerRejection(412000, ctx, xkm)).toBe("Lower than the last recorded 412,180 XKM.");
  });
  it("odometerWarnings names the tenant's unit", () => {
    expect(odometerWarnings(512180, ctx, xkm)[0]?.message).toBe(
      "That is about 16,667 XKM a day since the 412,180 XKM reading 6 days ago. Check the digits.",
    );
  });
});

describe("FR-INS-034's age", () => {
  it("FR-INS-034 names the previous reading's age", () => {
    const aged = { ...position, previousReadingAgeDays: 30 };
    const w = historyWarnings({ treads: [14, 14, 15], pressureKpa: 800 }, aged, ctx, NOW);
    expect(w.find((x) => x.code === "FR-INS-034")?.message).toBe(
      "Deeper than last time (12mm, 30 days ago). Was this tyre changed?",
    );
  });

  it("FR-INS-034 is unchanged when the age is absent", () => {
    const w = historyWarnings({ treads: [14, 14, 15], pressureKpa: 800 }, position, ctx, NOW);
    expect(w.find((x) => x.code === "FR-INS-034")?.message).toBe(
      "Deeper than last time (12mm). Was this tyre changed?",
    );
  });
});
