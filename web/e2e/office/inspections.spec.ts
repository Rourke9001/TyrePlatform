import { expect, test } from "@playwright/test";

import { actAsSandboxUser } from "../admin";
import {
  apiGet,
  configFor,
  createUnit,
  nominateSandboxDriver,
  postedResponse,
  submitMinimalInspection,
  SANDBOX_CONTROLLER,
  SANDBOX_DRIVER_HEADERS,
  type AxleConfiguration,
  type CaptureContext,
  uniqueRunSuffix,
} from "../sandbox";

const RUN = uniqueRunSuffix();
const FLEET = `T325-${RUN}`;

test.beforeEach(async ({ page }) => {
  await actAsSandboxUser(page, SANDBOX_CONTROLLER);
});

test("a controller reads a submitted inspection and voids it", async ({ page }) => {
  const configs = (await apiGet(page, "/api/axle-configurations")) as AxleConfiguration[];
  const unitId = await createUnit(page, FLEET, "HORSE", configFor(configs, "HORSE_6X4"));
  const task = await nominateSandboxDriver(page, unitId);
  const context = (await apiGet(
    page,
    `/api/capture/vehicles/${unitId}`,
    SANDBOX_DRIVER_HEADERS,
  )) as CaptureContext;
  const running = context.positions.filter((p) => !p.isSpare);
  expect(running, `no running position on ${FLEET}`).not.toHaveLength(0);
  const lowestTreadMm = 8;
  const submitted = await submitMinimalInspection(page, SANDBOX_DRIVER_HEADERS, {
    vehicleId: unitId,
    positionId: running[0].id,
    treadCount: context.config.treadReadingCount,
    lowestTreadMm,
    task_id: task.id,
    odometer_km: 1000,
  });
  expect(submitted.status(), await submitted.text()).toBe(201);

  await page.goto(`/fleet/units/${unitId}`);
  const list = page.getByRole("region", { name: "Inspections", exact: true });
  const row = list.getByRole("row").filter({ hasText: "Sandbox Driver" });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Latest");
  await expect(row).toContainText("1,000 km");

  await row.getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`/fleet/units/${unitId}/inspections/[0-9a-f-]{36}$`));
  const readings = page.getByRole("region", { name: "Readings", exact: true });
  const reading = readings
    .getByRole("row")
    .filter({ has: page.getByRole("rowheader", { name: running[0].code, exact: true }) });
  const lowest = `${lowestTreadMm.toFixed(1)} mm`;
  await expect(reading.getByRole("cell", { name: lowest, exact: true })).toBeVisible();
  await expect(reading).toContainText("800");

  await page.getByRole("button", { name: "Void inspection" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(FLEET);
  await dialog.getByRole("textbox", { name: "Reason" }).fill("e2e: wrong unit");
  const [voided] = await Promise.all([
    postedResponse(page, /^\/api\/inspections\/[^/]+\/void$/),
    dialog.getByRole("button", { name: "Void inspection" }).click(),
  ]);
  expect(voided.status()).toBe(204);
  await expect(page.getByText("Inspection voided.", { exact: false })).toBeVisible();
  await expect(page.getByText(/Reason: e2e: wrong unit\./)).toBeVisible();

  await page.goto(`/fleet/units/${unitId}`);
  const after = page
    .getByRole("region", { name: "Inspections", exact: true })
    .getByRole("row")
    .filter({ hasText: "Sandbox Driver" });
  await expect(after).toContainText("Voided");
  await expect(after).not.toContainText("Latest");
});
