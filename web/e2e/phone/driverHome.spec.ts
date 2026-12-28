import { expect, test, type Page } from "@playwright/test";

import { actAsSandboxUser } from "../admin";
import { startInspection } from "../captureSteps";
import { scrollTo, scrollTop } from "../menu";
import {
  apiGet,
  apiPost,
  configFor,
  createUnit,
  uniqueRunSuffix,
  type AxleConfiguration,
} from "../sandbox";

async function newDriver(page: Page, run: string): Promise<string> {
  const driver = (await apiPost(page, "/api/users", {
    email: `dh-driver-${run}@example.invalid`,
    displayName: `Home Driver ${run}`,
    role: "DRIVER",
  })) as { id: string };
  return driver.id;
}

async function horseConfiguration(page: Page): Promise<string> {
  const configs = (await apiGet(page, "/api/axle-configurations")) as AxleConfiguration[];
  return configFor(configs, "HORSE_6X4");
}

test("a card's heading and its first row start at the same place", async ({ page }) => {
  const run = uniqueRunSuffix();
  const fleet = `DH-${run}`;
  const unitId = await createUnit(page, fleet, "HORSE", await horseConfiguration(page));
  const driverId = await newDriver(page, run);
  await apiPost(page, "/api/trips", {
    motiveVehicleId: unitId,
    driverUserId: driverId,
    addTrailers: [],
  });
  await actAsSandboxUser(page, driverId);
  await page.goto("/my");

  const card = page.getByRole("region", { name: "Your trip" });
  const row = card.getByText(fleet);
  await expect(row).toBeVisible();
  const heading = await card.getByRole("heading", { name: "Your trip" }).boundingBox();
  expect(heading).not.toBeNull();
  expect((await row.boundingBox())?.x).toBeCloseTo(heading?.x ?? NaN, 0);
});

test("focus on Continue leaves the page where it is, and no task that has the focus is under it", async ({
  page,
}) => {
  const run = uniqueRunSuffix();
  const driverId = await newDriver(page, run);
  const configuration = await horseConfiguration(page);
  const units: { fleet: string; vehicleId: string; taskId: string }[] = [];
  for (const n of [1, 2, 3, 4, 5]) {
    const fleet = `DF${n}-${run}`;
    const vehicleId = await createUnit(page, fleet, "HORSE", configuration);
    const task = (await apiPost(page, `/api/vehicles/${vehicleId}/inspection-tasks`, {
      nomineeUserId: driverId,
    })) as { id: string };
    units.push({ fleet, vehicleId, taskId: task.id });
  }
  await page.setViewportSize({ width: 390, height: 500 });
  await actAsSandboxUser(page, driverId);
  await startInspection(page, units[0]);
  await expect(page.locator("[data-position-id]").first()).toBeVisible();
  await page.goto("/my");

  const go = page.getByRole("link", { name: `Continue ${units[0].fleet}` });
  await expect(go).toBeVisible();
  await scrollTo(page, 100);
  await go.focus();
  await expect(go).toBeFocused();
  expect(await scrollTop(page)).toBe(100);

  await scrollTo(page, 0);
  for (const { fleet } of units.slice(1)) {
    const task = page.getByRole("link", { name: fleet }).first();
    await task.focus();
    await expect(task).toBeFocused();
    const bottomOf = (box: { y: number; height: number } | null) =>
      box ? box.y + box.height : NaN;
    expect(bottomOf(await task.boundingBox())).toBeLessThan((await go.boundingBox())?.y ?? NaN);
  }
});
