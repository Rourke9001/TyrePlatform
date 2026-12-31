import { expect, test, type Page } from "@playwright/test";

import { actAsSandboxUser } from "../admin";
import {
  apiGet,
  apiPost,
  configFor,
  createUnit,
  nominateSandboxDriver,
  sandboxCatalogue,
  sandboxDepot,
  submitMinimalInspection,
  SANDBOX_CONTROLLER,
  SANDBOX_DRIVER_HEADERS,
  type AxleConfiguration,
  type CaptureContext,
  uniqueRunSuffix,
} from "../sandbox";

const RUN = uniqueRunSuffix();
const FLEET = `E${RUN}`;

test.beforeEach(async ({ page }) => {
  await actAsSandboxUser(page, SANDBOX_CONTROLLER);
});

function unitRow(page: Page) {
  return page
    .getByRole("row")
    .filter({ has: page.getByRole("link", { name: FLEET, exact: true }) });
}

test("a controller works a damage exception from raise to close", async ({ page }) => {
  const configs = (await apiGet(page, "/api/axle-configurations")) as AxleConfiguration[];
  const unitId = await createUnit(page, FLEET, "HORSE", configFor(configs, "HORSE_6X4"));
  const { sizeId, patternId } = await sandboxCatalogue(page);
  const stock = (await apiPost(page, "/api/tyres", {
    quantity: 1,
    sizeId,
    patternId,
    newTreadMm: "18.0",
    depotId: await sandboxDepot(page),
  })) as { tyres: { id: string }[] };
  const [tyre] = stock.tyres;

  const task = await nominateSandboxDriver(page, unitId);
  const context = (await apiGet(
    page,
    `/api/capture/vehicles/${unitId}`,
    SANDBOX_DRIVER_HEADERS,
  )) as CaptureContext;
  const running = context.positions.filter((p) => !p.isSpare);
  expect(running, `no running position on ${FLEET}`).not.toHaveLength(0);
  await apiPost(page, `/api/vehicles/${unitId}/fitments`, {
    tyreId: tyre.id,
    positionId: running[0].id,
    treadMm: "16",
    mountOrientation: "UNKNOWN",
    odometer: 900,
  });

  const submitted = await submitMinimalInspection(page, SANDBOX_DRIVER_HEADERS, {
    vehicleId: unitId,
    positionId: running[0].id,
    treadCount: context.config.treadReadingCount,
    task_id: task.id,
    odometer_km: 1000,
    readings: [
      {
        vehicle_id: unitId,
        position_id: running[0].id,
        tyre_id: tyre.id,
        pressure_kpa: null,
        treads: Array.from({ length: context.config.treadReadingCount }, (_, i) => 12 + i * 0.2),
        damage_flag: true,
        note: "e2e: cut in the sidewall",
      },
    ],
  });
  expect(submitted.status(), await submitted.text()).toBe(201);

  await page.goto("/exceptions?rule=FR-EXC-028");
  const raised = unitRow(page);
  await expect(raised).toHaveCount(1);
  await raised.getByRole("link", { name: /Damage reported/ }).click();
  await expect(page).toHaveURL(/\/exceptions\/[0-9a-f-]{36}$/);
  const recordUrl = page.url();
  const timeline = page.getByRole("list", { name: "Timeline" });
  await expect(timeline.getByRole("listitem")).toHaveCount(1);

  await page.getByRole("button", { name: "Acknowledge" }).click();
  await expect(timeline).toContainText("Acknowledged");

  await page.getByRole("button", { name: "Change" }).click();
  await page
    .getByRole("combobox", { name: "Assign to" })
    .selectOption({ label: "Sandbox Controller" });
  await expect(timeline).toContainText("Assigned to Sandbox Controller");

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/exceptions?mine=true");
  await expect(unitRow(page)).toHaveCount(1);
  const pastTheEdge = await unitRow(page)
    .getByRole("cell", { name: "Sandbox Controller" })
    .evaluate((cell) => {
      const name = document.createRange();
      name.selectNodeContents(cell);
      const list = cell.closest('[role="region"]')!;
      return name.getBoundingClientRect().right - list.getBoundingClientRect().right;
    });
  expect(pastTheEdge, "who has it, on a laptop").toBeLessThanOrEqual(0);

  await page.goto(recordUrl);
  await page.getByRole("button", { name: "Mark actioned" }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: /What was done/ }).fill("e2e: tyre turned");
  await dialog.getByRole("button", { name: "Mark actioned" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(timeline).toContainText("Marked actioned: e2e: tyre turned");

  await page.getByRole("button", { name: "Close", exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: /What was done/ }).fill("e2e: tyre replaced");
  await dialog.getByRole("button", { name: "Close exception" }).click();
  await expect(dialog).toHaveCount(0);

  await expect(
    page.getByText(/^Closed by Sandbox Controller on .+: e2e: tyre replaced$/),
  ).toBeVisible();
  for (const name of ["Acknowledge", "Mark actioned", "Change"]) {
    await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
  }
  await expect(page.getByRole("button", { name: "Close", exact: true })).toHaveCount(0);
  await expect(timeline.getByRole("listitem")).toHaveCount(5);

  await page.goto("/exceptions");
  await expect(page.getByRole("heading", { level: 1, name: "Exceptions" })).toBeVisible();
  await expect(page.getByText("Loading the exceptions…")).toHaveCount(0);
  await expect(unitRow(page)).toHaveCount(0);
  await page.goto("/exceptions?status=closed");
  await expect(unitRow(page)).toHaveCount(1);
});
