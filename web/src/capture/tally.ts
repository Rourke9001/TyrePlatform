import type { Draft } from "./draft";
import { treadsRead } from "./warnings";

export type DraftTally =
  | {
      kind: "units";
      units: { vehicleId: string; fleetNumber: string; read: number; total: number }[];
    }
  | { kind: "count"; fleetNumber: string | null; read: number };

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
      total: u.positions - absent.filter((s) => s.vehicleId === u.vehicleId).length,
    })),
  };
}
