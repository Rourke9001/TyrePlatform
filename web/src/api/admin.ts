import { apiGet, apiPost } from "./client";
import type { FleetUnit, UnitKind } from "./vehicles";

export type { UnitKind };

export interface AxleConfiguration {
  id: string;
  code: string;
  name: string;
  version: number;
  axleCount: number;
}

export interface NewUnit {
  fleetNumber: string;
  registration?: string;
  description?: string;
  configurationId: string;
  unitKind: UnitKind;
  homeDepotId?: string;
}

export type CreatedUnit = FleetUnit;

export type TenantRole = "DRIVER" | "TECHNICIAN" | "CONTROLLER" | "DEPOT_MANAGER" | "ORG_ADMIN";

export interface NewUser {
  email: string;
  displayName: string;
  staffNumber?: string;
  role: TenantRole;
  reactivate?: boolean;
}

export interface CreatedUser {
  id: string;
  email: string;
  displayName: string;
  role: string;
  staffNumber: string | null;
  active: boolean;
}

export function fetchAxleConfigurations(): Promise<AxleConfiguration[]> {
  return apiGet<AxleConfiguration[]>("/api/axle-configurations");
}

export function createUnit(body: NewUnit): Promise<CreatedUnit> {
  return apiPost<CreatedUnit>("/api/vehicles", body);
}

export function createUser(body: NewUser): Promise<CreatedUser> {
  return apiPost<CreatedUser>("/api/users", body);
}
