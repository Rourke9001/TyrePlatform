import { expect, test } from "@playwright/test";

import { actAsSandboxUser } from "../admin";
import {
  apiGet,
  apiPost,
  configFor,
  createUnit,
  uniqueRunSuffix,
  type AxleConfiguration,
} from "../sandbox";

test("a card's heading and its first row start at the same place", async ({ page }) => {
  const run = uniqueRunSuffix();
  const fleet = `DH-${run}`;
  const configs = (await apiGet(page, "/api/axle-configurations")) as AxleConfiguration[];
  const unitId = await createUnit(page, fleet, "HORSE", configFor(configs, "HORSE_6X4"));
  const driver = (await apiPost(page, "/api/users", {
    email: `dh-driver-${run}@example.invalid`,
    displayName: `Home Driver ${run}`,
    role: "DRIVER",
  })) as { id: string };
  await apiPost(page, "/api/trips", {
    motiveVehicleId: unitId,
    driverUserId: driver.id,
    addTrailers: [],
  });
  await actAsSandboxUser(page, driver.id);
  await page.goto("/my");

  const card = page.getByRole("region", { name: "Your trip" });
  const row = card.getByText(fleet);
  await expect(row).toBeVisible();
  const heading = await card.getByRole("heading", { name: "Your trip" }).boundingBox();
  expect(heading).not.toBeNull();
  expect((await row.boundingBox())?.x).toBeCloseTo(heading?.x ?? NaN, 0);
});
