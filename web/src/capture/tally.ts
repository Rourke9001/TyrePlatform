// Today's count of a held draft (spec D7): from the draft alone, since the
// rig's context is fetched live and may not be in hand on /my (Lead's call
// 15).

import type { Draft } from "./draft";
import { treadsRead } from "./warnings";

export type DraftTally =
  | {
      kind: "units";
      units: { vehicleId: string; fleetNumber: string; read: number; total: number }[];
    }
  | { kind: "count"; fleetNumber: string | null; read: number };

// The draft is an unversioned blob, so a field that is not a list reads as
// none: a held-draft read that rejects would fail every screen that asks
// what is held (red team M10).
function listOr<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

export function draftTally(draft: Draft): DraftTally {
  const read = Object.values(draft.positions).filter((p) => treadsRead(p.treads));
  if (!Array.isArray(draft.units)) {
    return { kind: "count", fleetNumber: draft.fleetNumber, read: read.length };
  }
  const absent = listOr<Draft["absentSpares"][number]>(draft.absentSpares);
  return {
    kind: "units",
    units: draft.units.map((u) => ({
      vehicleId: u.vehicleId,
      fleetNumber: u.fleetNumber,
      read: read.filter((p) => p.vehicleId === u.vehicleId).length,
      // The capture screen's tally leaves out a spare marked absent.
      total: u.positions - absent.filter((s) => s.vehicleId === u.vehicleId).length,
    })),
  };
}
