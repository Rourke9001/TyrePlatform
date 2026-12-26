import { expect, test as setup } from "@playwright/test";

import { MELUSI_DRIVER, NOMSA_CONTROLLER, TENANT_BAC } from "./bac";
import { assignedVehicle, FAR_FUTURE_DUE_ON } from "./driver";

const CONTROLLER_HEADERS = { "X-Tenant-ID": TENANT_BAC, "X-User-ID": NOMSA_CONTROLLER };

setup("BAC's driver holds a standing task on HORSE", async ({ request }) => {
  const horse = await assignedVehicle(request, "HORSE");
  const path = `/api/vehicles/${horse.id}/inspection-tasks`;
  const listed = await request.get(path, { headers: CONTROLLER_HEADERS });
  expect(listed.ok(), await listed.text()).toBeTruthy();
  const tasks = (await listed.json()) as { dueAt: string }[];
  if (tasks.some((t) => t.dueAt.startsWith(FAR_FUTURE_DUE_ON))) return;

  const created = await request.post(path, {
    headers: CONTROLLER_HEADERS,
    data: { dueOn: FAR_FUTURE_DUE_ON },
  });
  expect(created.status(), await created.text()).toBe(201);
  const task = (await created.json()) as { responsibleUserId: string | null };
  expect(task.responsibleUserId).toBe(MELUSI_DRIVER);
});
