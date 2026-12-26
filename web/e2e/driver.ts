import { expect, type APIRequestContext, type Page } from "@playwright/test";

import { actAs } from "./admin";
import { MELUSI_DRIVER, TENANT_BAC } from "./bac";

const HEADERS = { "X-Tenant-ID": TENANT_BAC, "X-User-ID": MELUSI_DRIVER };

export const FAR_FUTURE_DUE_ON = "2099-12-31";

export async function actAsDriver(page: Page): Promise<void> {
  await actAs(page, MELUSI_DRIVER, TENANT_BAC);
}

interface AssignedVehicle {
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
  const found = tasks.find(
    (t) => t.fleetNumber === "HORSE" && t.dueAt.startsWith(FAR_FUTURE_DUE_ON),
  );
  if (!found) {
    throw new Error(
      `the driver holds no task on HORSE due ${FAR_FUTURE_DUE_ON}; bacTasks.setup.ts plants it`,
    );
  }
  return { id: found.id };
}
