import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { actAs } from "./admin";
import { MELUSI_DRIVER, NOMSA_CONTROLLER, TENANT_BAC } from "./bac";

export const HEADERS = { "X-Tenant-ID": TENANT_BAC, "X-User-ID": MELUSI_DRIVER };
export const CONTROLLER_HEADERS = { "X-Tenant-ID": TENANT_BAC, "X-User-ID": NOMSA_CONTROLLER };

export const STANDING_DUE_ON = "2099-12-31";

export async function actAsDriver(page: Page): Promise<void> {
  await actAs(page, MELUSI_DRIVER, TENANT_BAC);
}

export interface AssignedVehicle {
  id: string;
  fleetNumber: string;
}

export async function assignedVehicle(
  request: APIRequestContext,
  fleetNumber: string,
): Promise<AssignedVehicle> {
  const res = await request.get("/api/my/vehicles", { headers: HEADERS });
  expect(res.ok()).toBeTruthy();
  const vehicles = (await res.json()) as AssignedVehicle[];
  const found = vehicles.find((v) => v.fleetNumber === fleetNumber);
  if (!found) {
    throw new Error(
      `${fleetNumber} is not assigned to the seeded driver: got ${vehicles
        .map((v) => v.fleetNumber)
        .join(", ")}`,
    );
  }
  return found;
}

interface TaskRow {
  id: string;
  vehicleId: string;
  fleetNumber: string;
  dueAt: string;
}

export async function standingTask(request: APIRequestContext): Promise<{ id: string }> {
  const res = await request.get("/api/my/tasks", { headers: HEADERS });
  expect(res.ok()).toBeTruthy();
  const tasks = (await res.json()) as TaskRow[];
  const found = tasks.find((t) => t.fleetNumber === "HORSE" && t.dueAt.startsWith(STANDING_DUE_ON));
  if (!found) {
    throw new Error(
      `the driver holds no task on HORSE due ${STANDING_DUE_ON}; bacTasks.setup.ts plants it`,
    );
  }
  return { id: found.id };
}

export async function scheduleTask(
  request: APIRequestContext,
  unitId: string,
): Promise<{ id: string }> {
  const res = await request.post(`/api/vehicles/${unitId}/inspection-tasks`, {
    headers: CONTROLLER_HEADERS,
    data: {},
  });
  expect(res.status(), await res.text()).toBe(201);
  return (await res.json()) as { id: string };
}
