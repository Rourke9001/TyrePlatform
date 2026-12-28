import type { QueryKey } from "@tanstack/react-query";

import type { DashboardParams, ExceptionsParams } from "../../api/dashboard";

export function axleConfigurationsKey(tenantId: string): QueryKey {
  return ["axle-configurations", tenantId];
}

export function unitKey(unitId: string): QueryKey {
  return ["unit", unitId];
}

export function unitFitmentsKey(unitId: string): QueryKey {
  return ["unit-fitments", unitId];
}

export function unitTasksKey(unitId: string): QueryKey {
  return ["unit-tasks", unitId];
}

export function unitTasksPrefix(): QueryKey {
  return ["unit-tasks"];
}

export function unitTripKey(unitId: string): QueryKey {
  return ["unit-trip", unitId];
}

export function unitTripsPrefix(): QueryKey {
  return ["unit-trip"];
}

export function driversKey(tenantKey: string): QueryKey {
  return ["drivers", tenantKey];
}

export function tripBlockersKey(unitId: string, addTrailers: string[]): QueryKey {
  return ["trip-blockers", unitId, addTrailers];
}

export function tripBlockersPrefix(): QueryKey {
  return ["trip-blockers"];
}

export function tyresKey(tenantKey: string): QueryKey {
  return ["tyres", tenantKey];
}

export function tyreHistoryPrefix(tenantKey: string): QueryKey {
  return [...tyresKey(tenantKey), "history"];
}

export function tyreHistoryKey(tenantKey: string, tyreId: string): QueryKey {
  return [...tyreHistoryPrefix(tenantKey), tyreId];
}

export function tyreCatalogueKey(tenantKey: string): QueryKey {
  return ["tyre-catalogue", tenantKey];
}

export function priceEstimateKey(
  tenantKey: string,
  sizeId: string,
  patternId: string,
  brandId: string,
  receivedDate: string,
): QueryKey {
  return ["price-estimate", tenantKey, sizeId, patternId, brandId, receivedDate];
}

export function openReceiptsKey(tenantKey: string): QueryKey {
  return ["tyre-receipts", tenantKey, "open"];
}

export function fleetSettingsKey(tenantKey: string): QueryKey {
  return ["fleet-settings", tenantKey];
}

export function depotsKey(tenantKey: string): QueryKey {
  return ["depots", tenantKey];
}

export function operatingGroupsKey(tenantKey: string): QueryKey {
  return ["operating-groups", tenantKey];
}

export function openFitmentsKey(tenantKey: string): QueryKey {
  return ["open-fitments", tenantKey];
}

export function retreadJobsKey(tenantKey: string): QueryKey {
  return ["retread-jobs", tenantKey];
}

export function vehiclesKey(tenantKey: string): QueryKey {
  return ["vehicles", tenantKey];
}

export function onboardingProgressKey(tenantKey: string): QueryKey {
  return [...vehiclesKey(tenantKey), "onboarding-progress"];
}

export function rigsKey(tenantKey: string): QueryKey {
  return ["rigs", tenantKey];
}

export function observationsKey(tenantKey: string): QueryKey {
  return ["observations", tenantKey];
}

export function tyreDifferencesKey(tenantKey: string): QueryKey {
  return ["tyre-differences", tenantKey];
}

export function dashboardKey(tenantKey: string, params: DashboardParams = {}): QueryKey {
  return ["dashboard", tenantKey, params];
}

export function exceptionsKey(tenantKey: string, params: ExceptionsParams = {}): QueryKey {
  return ["exceptions", tenantKey, params];
}

export function exceptionRecordPrefix(tenantKey: string): QueryKey {
  return ["exception", tenantKey];
}

export function exceptionRecordKey(tenantKey: string, id: string): QueryKey {
  return [...exceptionRecordPrefix(tenantKey), id];
}

export function atRiskKey(tenantKey: string, depot?: string): QueryKey {
  return ["at-risk", tenantKey, depot ?? null];
}

export function sparesKey(tenantKey: string, depot?: string): QueryKey {
  return ["spares", tenantKey, depot ?? null];
}

export function unitInspectionsKey(unitId: string): QueryKey {
  return ["unit-inspections", unitId];
}

export function unitInspectionsPrefix(): QueryKey {
  return ["unit-inspections"];
}

export function unitInspectionKey(unitId: string, inspectionId: string): QueryKey {
  return ["unit-inspection", unitId, inspectionId];
}

export function unitInspectionPrefix(): QueryKey {
  return ["unit-inspection"];
}

export function unitConditionKey(unitId: string): QueryKey {
  return ["unit-condition", unitId];
}

export function unitConditionPrefix(): QueryKey {
  return ["unit-condition"];
}

export function unitPrefix(): QueryKey {
  return ["unit"];
}

export function dashboardRefreshKeys(tenantKey: string): QueryKey[] {
  return [
    ["dashboard", tenantKey],
    ["spares", tenantKey],
    ["exceptions", tenantKey],
    ["at-risk", tenantKey],
  ];
}

export function fitmentRefreshKeys(tenantKey: string, unitIds: string[]): QueryKey[] {
  return [
    ...unitIds.flatMap((id) => [unitKey(id), unitFitmentsKey(id), unitConditionKey(id)]),
    tyresKey(tenantKey),
    openFitmentsKey(tenantKey),
    vehiclesKey(tenantKey),
    ...dashboardRefreshKeys(tenantKey),
  ];
}
