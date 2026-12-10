import { describe, expect, it } from "vitest";

import { captureContext } from "../test/fixtures";
import type { CaptureContext } from "./captureContext";
import { cellKey, type Draft, type DraftPosition } from "./draft";
import { rigPositions } from "./rig";
import { reviewRows } from "./reviewRows";

const ctx: CaptureContext = {
  ...captureContext(),
  positions: [1, 2, 3, 4, 5].map((n) => ({
    ...captureContext().positions[0],
    id: `p${String(n)}`,
    code: String(n),
    sequence: n,
  })),
};
const rig = rigPositions([ctx]);
function where(cell: string): string {
  const r = rig.find((x) => x.key === cell);
  return r ? `Position ${String(r.displayNumber)}` : "LINK-A";
}

function pos(positionId: string, over: Partial<DraftPosition> = {}): DraftPosition {
  return {
    positionId,
    vehicleId: ctx.vehicleId,
    tyreId: "t1",
    treads: [9, 9, 9],
    pressureKpa: 800,
    pressureTemperature: "UNKNOWN",
    damageFlag: false,
    damageType: null,
    tyreDiffers: false,
    note: null,
    seconds: 1,
    warnings: [],
    ...over,
  };
}

function draftOf(positions: DraftPosition[]): Draft {
  return {
    clientUuid: "c1",
    vehicleId: ctx.vehicleId,
    fleetNumber: ctx.fleetNumber,
    combinationId: null,
    observedMemberVehicleIds: [],
    taskId: null,
    startedAt: "2026-12-10T06:00:00Z",
    odometerKm: null,
    comment: null,
    defectReport: null,
    // Inserted out of rig order, so the rows' order is shown to be the rig's.
    positions: Object.fromEntries(positions.map((p) => [cellKey(p.vehicleId, p.positionId), p])),
    warnings: [],
    absentSpares: [],
    driverSubject: "oid-driver-1",
    legacy: false,
    units: null,
  };
}

const at = (id: string) => cellKey(ctx.vehicleId, id);
const asked = [
  { code: "FR-INS-039" as const, enteredValue: null, response: "ACKNOWLEDGED" as const },
];

// Spec D5: what the review says of each tyre's damage, flag and photographs.
describe("reviewRows", () => {
  it("names damage and the flag on a read tyre", () => {
    const rows = reviewRows(
      rig,
      draftOf([pos("p5", { damageType: "Cut", tyreDiffers: true })]),
      new Map(),
      where,
    );
    expect(rows.map((r) => [r.where, r.words])).toEqual([
      ["Position 5", "damage, Cut"],
      ["Position 5", "not the tyre expected"],
    ]);
    expect(rows[0].cell).toBe(at("p5"));
  });

  it("names an asked-for photograph only while none is held", () => {
    const draft = draftOf([pos("p5", { warnings: asked })]);
    expect(reviewRows(rig, draft, new Map(), where).map((r) => r.words)).toEqual([
      "photo asked for, none taken",
    ]);
    expect(reviewRows(rig, draft, new Map([[at("p5"), 1]]), where)).toEqual([]);
  });

  it("says what an unread tyre holds will not be sent", () => {
    const draft = draftOf([
      pos("p5", { treads: [9, null, null], damageType: "Cut", tyreDiffers: true }),
    ]);
    expect(reviewRows(rig, draft, new Map([[at("p5"), 2]]), where).map((r) => r.words)).toEqual([
      "no tread readings, so its damage note, tyre report and photos will not be sent",
    ]);
  });

  // Review Focus 1: a photograph on a tyre the draft holds nothing for.
  it("names a photo-only cell", () => {
    expect(reviewRows(rig, draftOf([]), new Map([[at("p3"), 1]]), where)).toEqual([
      {
        key: `${at("p3")}-unsent`,
        cell: at("p3"),
        where: "Position 3",
        words: "no tread readings, so its photo will not be sent",
      },
    ]);
  });

  // Red team M12: a cell of a unit the rig no longer has comes last.
  it("lists a cell the rig no longer has after the rig's, by its unit", () => {
    const gone = cellKey("v-gone", "p1");
    const rows = reviewRows(
      rig,
      draftOf([pos("p2", { tyreDiffers: true })]),
      new Map([[gone, 1]]),
      where,
    );
    expect(rows.map((r) => [r.where, r.words])).toEqual([
      ["Position 2", "not the tyre expected"],
      ["LINK-A", "no tread readings, so its photo will not be sent"],
    ]);
  });

  it("follows the rig's order, not the draft's", () => {
    const rows = reviewRows(
      rig,
      draftOf([pos("p4", { tyreDiffers: true }), pos("p1", { tyreDiffers: true })]),
      new Map(),
      where,
    );
    expect(rows.map((r) => r.where)).toEqual(["Position 1", "Position 4"]);
  });

  it("says nothing of a clean draft", () => {
    expect(reviewRows(rig, draftOf([pos("p1"), pos("p2")]), new Map(), where)).toEqual([]);
  });
});
