import { expect, test } from "@playwright/test";

import { actAsUser } from "./admin";
import {
  apiGet,
  apiPost,
  configFor,
  createUnit,
  posted,
  CONTROLLER,
  TENANT,
  type AxleConfiguration,
} from "./sandbox";

test.describe.configure({ mode: "serial" });

test.skip(
  ({ browserName, isMobile }) => browserName !== "chromium" || isMobile,
  "a writing spec runs on one project; this is the fleet screen, judged at desktop size",
);

const RUN = Date.now().toString().slice(-6);
const HORSE_FLEET = `P6H-${RUN}`;
const TRAILER_FLEET = `P6T-${RUN}`;
const DRIVER_NAME = `Trip Driver ${RUN}`;

test.beforeEach(async ({ page }) => {
  await actAsUser(page, CONTROLLER);
});

test("a controller starts and ends a trip, and the driver's phone follows it", async ({
  page,
  browser,
}) => {
  const configs = (await apiGet(page, "/api/axle-configurations")) as AxleConfiguration[];
  const horseId = await createUnit(page, HORSE_FLEET, "HORSE", configFor(configs, "HORSE_6X4"));
  const trailerId = await createUnit(
    page,
    TRAILER_FLEET,
    "TRAILER",
    configFor(configs, "TRAILER_2AXLE"),
  );
  const driver = (await apiPost(page, "/api/users", {
    email: `trip-driver-${RUN}@example.invalid`,
    displayName: DRIVER_NAME,
    role: "DRIVER",
  })) as { id: string };
  const driverHeaders = { "X-Tenant-ID": TENANT, "X-User-ID": driver.id };

  await page.goto(`/fleet/units/${horseId}`);
  const panel = page.getByRole("region", { name: "Trip", exact: true });
  await expect(panel.getByText("Not on a trip.")).toBeVisible();
  await panel.getByLabel("Driver", { exact: true }).selectOption(driver.id);
  await panel.getByLabel("Add a trailer", { exact: true }).selectOption({ label: TRAILER_FLEET });
  await panel.getByRole("button", { name: "Add", exact: true }).click();
  await Promise.all([
    posted(page, /^\/api\/trips$/),
    panel.getByRole("button", { name: "Start trip", exact: true }).click(),
  ]);
  await expect(panel.getByText(`Driver: ${DRIVER_NAME}`)).toBeVisible();
  await expect(panel.getByText(`Towing ${TRAILER_FLEET}`)).toBeVisible();

  const driverContext = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const driverPage = await driverContext.newPage();
  await actAsUser(driverPage, driver.id);
  await driverPage.goto("/my");
  const yourTrip = driverPage.getByRole("region", { name: "Your trip" });
  await expect(yourTrip.getByRole("listitem")).toHaveText([HORSE_FLEET, TRAILER_FLEET]);
  const vehicles = (await apiGet(driverPage, "/api/my/vehicles", driverHeaders)) as {
    id: string;
  }[];
  expect(vehicles.map((v) => v.id).sort()).toEqual([horseId, trailerId].sort());

  await Promise.all([
    posted(page, /^\/api\/trips\/[^/]+\/end$/),
    panel.getByRole("button", { name: "End trip", exact: true }).click(),
  ]);
  await expect(panel.getByText("Not on a trip.")).toBeVisible();
  const open = (await apiGet(page, "/api/combinations?open=true")) as {
    motiveVehicleId: string;
    members: { vehicleId: string }[];
  }[];
  const rig = open.find((r) => r.motiveVehicleId === horseId);
  expect(rig?.members.map((m) => m.vehicleId)).toContain(trailerId);

  await driverPage.reload();
  await expect(driverPage.getByText("You are not on a trip.")).toBeVisible();
  expect(await apiGet(driverPage, "/api/my/vehicles", driverHeaders)).toEqual([]);
  await driverContext.close();
});
