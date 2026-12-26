import { describe, expect, it } from "vitest";

import type { CaptureContext, CapturePosition } from "./captureContext";
import type { Draft, DraftPosition } from "./draft";
import { cellKey } from "./draft";
import { toSubmitPayload } from "./payload";
import { completenessByUnit, deriveProgress, nextOutstanding, rigPositions } from "./rig";

const position = (
  over: Partial<CapturePosition> & { id: string; sequence: number },
): CapturePosition => ({
  vehicleId: "v",
  code: String(over.sequence),
  axleClass: "DRIVE",
  axleType: "FIXED",
  side: "LEFT",
  axleNumber: 1,
  isSpare: false,
  unitLabel: null,
  tyreId: null,
  tyreCode: null,
  previousGoverningMm: null,
  previousReadingAt: null,
  fitmentSincePrevious: false,
  targetKpa: 800,
  warnUnderPct: 10,
  criticalUnderPct: 20,
  warnOverPct: 10,
  criticalOverPct: 20,
  ...over,
});

const unit = (
  vehicleId: string,
  fleetNumber: string,
  positions: CapturePosition[],
): CaptureContext => ({
  vehicleId,
  fleetNumber,
  registration: null,
  unitKind: "HORSE",
  lastOdometerKm: null,
  lastOdometerAt: null,
  combination: null,
  positions: positions.map((p) => ({ ...p, vehicleId })),
  config: {
    treadReadingCount: 3,
    treadGranularityMm: 1.0,
    widthSpreadWarnMm: 4,
    wearRateAlertMultiple: 3,
    removalThresholdMm: 4,
    captureSpares: true,
  },
  cohortWearRateMmPerMonth: {},
});

const horse = unit("v-horse", "BAC039SP", [
  position({ id: "hs", sequence: 99, isSpare: true, axleClass: "SPARE", side: null }),
  position({ id: "h2", sequence: 2, axleClass: "STEER" }),
  position({ id: "h1", sequence: 1, axleClass: "STEER" }),
]);

const link = unit("v-link", "BAC040SP", [
  position({ id: "l2", sequence: 2, axleClass: "TRAILER" }),
  position({ id: "l1", sequence: 1, axleClass: "TRAILER" }),
]);

const linkOfSameConfiguration = unit("v-linkOfSameConfiguration", "BAC041SP", [
  position({ id: "l1", sequence: 1, axleClass: "TRAILER" }),
  position({ id: "l2", sequence: 2, axleClass: "TRAILER" }),
]);

describe("rigPositions", () => {
  it("numbers running positions continuously across member units", () => {
    const rig = rigPositions([horse, link]);
    const running = rig.filter((r) => !r.position.isSpare);
    expect(running.map((r) => r.rigNumber)).toEqual([1, 2, 3, 4]);
    expect(running.map((r) => r.position.id)).toEqual(["h1", "h2", "l1", "l2"]);
  });

  it("renumbers when the composition order changes", () => {
    const running = rigPositions([link, horse]).filter((r) => !r.position.isSpare);
    expect(running.map((r) => r.position.id)).toEqual(["l1", "l2", "h1", "h2"]);
    expect(running.map((r) => r.rigNumber)).toEqual([1, 2, 3, 4]);
    const inOneOrder = rigPositions([horse, link]).find((r) => r.position.id === "l1");
    const inTheOther = rigPositions([link, horse]).find((r) => r.position.id === "l1");
    expect(inOneOrder?.rigNumber).toBe(3);
    expect(inTheOther?.rigNumber).toBe(1);
  });

  it("gives a spare no running number", () => {
    const spare = rigPositions([horse, link]).find((r) => r.position.isSpare);
    expect(spare?.rigNumber).toBeNull();
  });

  it("keeps each position bound to the unit that owns it", () => {
    const rig = rigPositions([horse, link]);
    expect(rig.find((r) => r.position.id === "l1")?.unit.fleetNumber).toBe("BAC040SP");
    expect(rig.find((r) => r.position.id === "l1")?.position.vehicleId).toBe("v-link");
  });

  it("handles a solo unit without inventing a rig", () => {
    const running = rigPositions([horse]).filter((r) => !r.position.isSpare);
    expect(running.map((r) => r.rigNumber)).toEqual([1, 2]);
  });

  it("sorts a unit's positions by sequence, not API order", () => {
    const servedOutOfOrder = unit("v", "BAC042SP", [
      position({ id: "third", sequence: 3 }),
      position({ id: "first", sequence: 1 }),
      position({ id: "second", sequence: 2 }),
    ]);
    expect(rigPositions([servedOutOfOrder]).map((r) => r.position.id)).toEqual([
      "first",
      "second",
      "third",
    ]);
  });
});

describe("completenessByUnit", () => {
  it("tells two units of the same configuration apart", () => {
    const rig = rigPositions([link, linkOfSameConfiguration]);
    expect(new Set(rig.map((r) => r.key)).size).toBe(rig.length);
    expect(rig.filter((r) => r.position.id === "l1").map((r) => r.key)).toEqual([
      cellKey("v-link", "l1"),
      cellKey("v-linkOfSameConfiguration", "l1"),
    ]);

    const done = new Set([cellKey("v-link", "l1"), cellKey("v-link", "l2")]);
    expect(completenessByUnit([link, linkOfSameConfiguration], done, new Set())).toEqual([
      { vehicleId: "v-link", fleetNumber: "BAC040SP", done: 2, total: 2 },
      { vehicleId: "v-linkOfSameConfiguration", fleetNumber: "BAC041SP", done: 0, total: 2 },
    ]);
  });

  it("reports progress for each member unit", () => {
    const done = new Set([
      cellKey("v-horse", "h1"),
      cellKey("v-horse", "hs"),
      cellKey("v-link", "l1"),
    ]);
    expect(completenessByUnit([horse, link], done, new Set())).toEqual([
      { vehicleId: "v-horse", fleetNumber: "BAC039SP", done: 2, total: 3 },
      { vehicleId: "v-link", fleetNumber: "BAC040SP", done: 1, total: 2 },
    ]);
  });
});

describe("spares as tenant configuration and as observations (TYRE-155)", () => {
  const noSpares = (u: CaptureContext): CaptureContext => ({
    ...u,
    config: { ...u.config, captureSpares: false },
  });

  it("drops the spare cell when the tenant does not capture spares", () => {
    const cells = rigPositions([noSpares(horse), link]);
    expect(cells.map((r) => r.position.id)).toEqual(["h1", "h2", "l1", "l2"]);
    const [h] = completenessByUnit([noSpares(horse), link], new Set(), new Set());
    expect(h.total).toBe(2);
  });

  it("takes an absent spare out of the unit's total and reports the unit done", () => {
    const done = new Set([cellKey("v-horse", "h1"), cellKey("v-horse", "h2")]);
    const absent = new Set([cellKey("v-horse", "hs")]);
    const [h] = completenessByUnit([horse], done, absent);
    expect(h).toEqual({ vehicleId: "v-horse", fleetNumber: "BAC039SP", done: 2, total: 2 });
  });

  it("does not count an absent spare as done on a unit that is not", () => {
    const absent = new Set([cellKey("v-horse", "hs")]);
    const [h] = completenessByUnit([horse], new Set(), absent);
    expect(h).toEqual({ vehicleId: "v-horse", fleetNumber: "BAC039SP", done: 0, total: 2 });
  });
});

describe("the count on screen and the completeness sent", () => {
  const read = (vehicleId: string, positionId: string): DraftPosition => ({
    vehicleId,
    positionId,
    tyreId: null,
    treads: [12, 12, 12],
    pressureKpa: 800,
    pressureTemperature: "UNKNOWN",
    damageType: null,
    tyreDiffers: false,
    note: null,
    seconds: 5,
    warnings: [],
  });

  it.each([
    ["a spare still to find", [], { done: 3, expected: 5 }, 60],
    [
      "a spare marked absent",
      [{ vehicleId: "v-horse", positionId: "hs" }],
      { done: 3, expected: 4 },
      75,
    ],
  ])(
    "agree with %s and a reading of a unit no longer on the rig",
    (_, absentSpares, count, pct) => {
      const readings = [
        read("v-horse", "h1"),
        read("v-horse", "h2"),
        read("v-link", "l1"),
        read("v-gone", "g1"),
      ];
      const draft: Draft = {
        clientUuid: "u",
        vehicleId: "v-horse",
        fleetNumber: "BAC039SP",
        combinationId: null,
        observedMemberVehicleIds: ["v-horse", "v-link"],
        taskId: null,
        startedAt: "2026-09-06T08:00:00Z",
        odometerKm: null,
        comment: null,
        defectReport: null,
        positions: Object.fromEntries(readings.map((p) => [cellKey(p.vehicleId, p.positionId), p])),
        warnings: [],
        absentSpares,
        driverSubject: "oid-driver-1",
        legacy: false,
        units: null,
      };
      const progress = deriveProgress([horse, link], draft, 0, {
        pressure: "kPa",
        distance: "km",
        distanceLongName: "kilometres",
      });
      expect({ done: progress.doneCount, expected: progress.expectedPositions }).toEqual(count);
      const payload = toSubmitPayload(draft, {
        submittedAt: "2026-09-06T08:05:00Z",
        granularityMm: 1,
        deviceId: "device-1",
        appVersion: "0.0.0",
        rigCells: progress.rig.map((r) => r.key),
      });
      expect(payload.completeness_pct).toBe(pct);
    },
  );
});

describe("nextOutstanding", () => {
  const rig = rigPositions([horse, link]);
  const at = (vehicleId: string, id: string) => cellKey(vehicleId, id);

  it("goes forward to the next position still outstanding", () => {
    const done = new Set([at("v-horse", "h1")]);
    expect(nextOutstanding(rig, done, at("v-horse", "h1"))?.position.id).toBe("h2");
  });

  it("skips an earlier gap on the way forward and returns to it at the end", () => {
    const done = new Set([at("v-horse", "h2"), at("v-link", "l1")]);
    expect(nextOutstanding(rig, done, at("v-horse", "h2"))?.position.id).toBe("l2");
    const all = new Set([...done, at("v-link", "l2"), at("v-horse", "hs")]);
    expect(nextOutstanding(rig, all, at("v-horse", "hs"))?.position.id).toBe("h1");
  });

  it("leaves the spares until after every running position", () => {
    const done = new Set([at("v-horse", "h1"), at("v-horse", "h2")]);
    expect(nextOutstanding(rig, done, at("v-horse", "h2"))?.position.id).toBe("l1");
    const running = new Set([...done, at("v-link", "l1"), at("v-link", "l2")]);
    expect(nextOutstanding(rig, running, at("v-link", "l2"))?.key).toBe(at("v-horse", "hs"));
  });

  it("asks by cell, so a second unit of the same configuration is not skipped", () => {
    const superlink = rigPositions([link, linkOfSameConfiguration]);
    const done = new Set([at("v-link", "l1"), at("v-link", "l2")]);
    expect(nextOutstanding(superlink, done, at("v-link", "l2"))?.key).toBe(
      at("v-linkOfSameConfiguration", "l1"),
    );
  });

  it("gives back nothing once every position is captured", () => {
    const done = new Set(rig.map((r) => r.key));
    expect(nextOutstanding(rig, done, at("v-link", "l2"))).toBeNull();
  });
});
