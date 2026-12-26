import type { Draft } from "./draft";
import { treadsRead } from "./warnings";

export type DraftTally =
  | {
      kind: "units";
      units: { vehicleId: string; fleetNumber: string; read: number; total: number }[];
    }
  | { kind: "count"; fleetNumber: string | null; read: number };

export function draftTally(draft: Draft): DraftTally {
  const read = Object.values(draft.positions).filter((p) => treadsRead(p.treads));
  if (draft.units === null) {
    return { kind: "count", fleetNumber: draft.fleetNumber, read: read.length };
  }
  return {
    kind: "units",
    units: draft.units.map((u) => ({
      vehicleId: u.vehicleId,
      fleetNumber: u.fleetNumber,
      read: read.filter((p) => p.vehicleId === u.vehicleId).length,
      total: u.positions - draft.absentSpares.filter((s) => s.vehicleId === u.vehicleId).length,
    })),
  };
}
