import { describe, expect, it } from "vitest";

import { cellKey, type Draft, type DraftPosition } from "./draft";
import { draftTally } from "./tally";

function pos(vehicleId: string, positionId: string, treads: (number | null)[]): DraftPosition {
  return {
    positionId,
    vehicleId,
    tyreId: null,
    treads,
    pressureKpa: null,
    pressureTemperature: "UNKNOWN",
    damageFlag: false,
    damageType: null,
    tyreDiffers: false,
    note: null,
    seconds: 0,
    warnings: [],
  };
}

function draftOf(positions: DraftPosition[], extra: Partial<Draft> = {}): Draft {
  return {
    clientUuid: "c1",
    vehicleId: "h",
    fleetNumber: "H14",
    combinationId: null,
    observedMemberVehicleIds: [],
    taskId: null,
    startedAt: "2026-12-10T06:00:00Z",
    odometerKm: null,
    comment: null,
    defectReport: null,
    positions: Object.fromEntries(positions.map((p) => [cellKey(p.vehicleId, p.positionId), p])),
    warnings: [],
    absentSpares: [],
    driverSubject: "oid-driver-1",
    legacy: false,
    units: null,
    ...extra,
  };
}

const positions = [
  pos("h", "1", [9, 9, 9]),
  pos("h", "2", [9, 9, 9]),
  pos("h", "3", [9, 9, 9]),
  pos("h", "4", [9, null, null]),
];

// Spec D7 and Lead's call 15: Today's counts come from the draft, the capture
// screen's tally, with a unit's absent spares out of its total.
describe("draftTally", () => {
  it("counts each summary unit's read tyres against its total less its absent spares", () => {
    const draft = draftOf(positions, {
      units: [
        { vehicleId: "h", fleetNumber: "H14", positions: 10 },
        { vehicleId: "a", fleetNumber: "LINK-A", positions: 8 },
      ],
      absentSpares: [{ vehicleId: "a", positionId: "s1" }],
    });
    expect(draftTally(draft)).toEqual({
      kind: "units",
      units: [
        { vehicleId: "h", fleetNumber: "H14", read: 3, total: 10 },
        { vehicleId: "a", fleetNumber: "LINK-A", read: 0, total: 7 },
      ],
    });
  });

  it("counts the read tyres alone where the draft holds no summary", () => {
    expect(draftTally(draftOf(positions))).toEqual({ kind: "count", fleetNumber: "H14", read: 3 });
  });

  // Red team M10: a malformed row reads as none rather than rejecting the
  // held-draft read every screen leans on.
  it("reads a units or absentSpares that is not a list as none", () => {
    const draft = draftOf(positions, {
      units: {} as unknown as Draft["units"],
      absentSpares: {} as unknown as Draft["absentSpares"],
    });
    expect(draftTally(draft)).toEqual({ kind: "count", fleetNumber: "H14", read: 3 });
  });
});
