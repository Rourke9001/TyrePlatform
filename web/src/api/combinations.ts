import { apiGet, apiPost } from "./client";
import type { UnitKind } from "./admin";

interface RigMember {
  vehicleId: string;
  fleetNumber: string;
  sequence: number;
  descriptor: string | null;
  unitKind: UnitKind;
}

export interface Rig {
  id: string;
  motiveVehicleId: string;
  motiveFleetNumber: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  members: RigMember[];
}

export interface NewRig {
  motiveVehicleId: string;
  towed: { vehicleId: string; descriptor?: string }[];
  effectiveOn?: string;
}

export function fetchRigs(): Promise<Rig[]> {
  return apiGet<Rig[]>("/api/combinations");
}

export function createRig(body: NewRig): Promise<Rig> {
  return apiPost<Rig>("/api/combinations", body);
}

export function endRig(rigId: string, body: { endedOn?: string }): Promise<Rig> {
  return apiPost<Rig>(`/api/combinations/${rigId}/end`, body);
}
