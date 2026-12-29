import { expect, test } from "@playwright/test";

import { actAsSandboxUser, openPageAsSandboxUser } from "../admin";
import {
  apiGet,
  apiPost,
  configFor,
  createUnit,
  postSucceeded,
  SANDBOX_CONTROLLER,
  SANDBOX_TENANT,
  type AxleConfiguration,
  uniqueRunSuffix,
} from "../sandbox";

const RUN = uniqueRunSuffix();
const HORSE_FLEET = `P6H-${RUN}`;
const TRAILER_FLEET = `P6T-${RUN}`;
const DRIVER_NAME = `Trip Driver ${RUN}`;

test.beforeEach(async ({ page }) => {
  await actAsSandboxUser(page, SANDBOX_CONTROLLER);
});

for (const width of [1440, 390]) {
  test(`nothing below the trailers moves when their list comes, ${width} wide`, async ({
    page,
  }) => {
    const configs = (await apiGet(page, "/api/axle-configurations")) as AxleConfiguration[];
    const unitId = await createUnit(
      page,
      `P6W${width}-${RUN}`,
      "HORSE",
      configFor(configs, "HORSE_6X4"),
    );
    let come = (): void => undefined;
    const held = new Promise<void>((resolve) => (come = resolve));
    await page.route(
      ({ pathname }) => pathname === "/api/vehicles",
      async (route) => {
        await held;
        return route.fallback();
      },
    );
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/fleet/units/${unitId}`);
    const trailers = page.getByLabel("Add a trailer");
    await expect(trailers).toHaveText("Loading…");
    const places = async () => {
      const add = await page.getByRole("button", { name: "Add", exact: true }).boundingBox();
      const start = await page.getByRole("button", { name: "Start trip" }).boundingBox();
      return [add, start];
    };
    const before = await places();
    come();
    await expect(trailers.locator("option")).not.toHaveCount(1);
    expect(await places()).toEqual(before);
  });
}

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
  const driverHeaders = { "X-Tenant-ID": SANDBOX_TENANT, "X-User-ID": driver.id };

  await page.goto(`/fleet/units/${horseId}`);
  const panel = page.getByRole("region", { name: "Trip", exact: true });
  await expect(panel.getByText("Not on a trip.")).toBeVisible();
  await panel.getByLabel("Driver", { exact: true }).selectOption(driver.id);
  await panel.getByLabel("Add a trailer", { exact: true }).selectOption({ label: TRAILER_FLEET });
  await panel.getByRole("button", { name: "Add", exact: true }).click();
  await Promise.all([
    postSucceeded(page, /^\/api\/trips$/),
    panel.getByRole("button", { name: "Start trip", exact: true }).click(),
  ]);
  await expect(panel.getByText(`Driver: ${DRIVER_NAME}`)).toBeVisible();
  await expect(panel.getByText(`Towing ${TRAILER_FLEET}`)).toBeVisible();

  const driverPage = await openPageAsSandboxUser(browser, driver.id);
  await driverPage.goto("/my");
  const yourTrip = driverPage.getByRole("region", { name: "Your trip" });
  await expect(yourTrip.getByRole("listitem")).toHaveText([HORSE_FLEET, TRAILER_FLEET]);
  const vehicles = (await apiGet(driverPage, "/api/my/vehicles", driverHeaders)) as {
    id: string;
  }[];
  expect(vehicles.map((v) => v.id).sort()).toEqual([horseId, trailerId].sort());

  const ends: string[] = [];
  page.on("request", (request) => {
    if (/\/api\/trips\/[^/]+\/end$/.test(request.url())) ends.push(request.url());
  });
  await panel.getByRole("button", { name: "End trip", exact: true }).click();
  const question = page.getByRole("dialog", { name: `End the trip of ${HORSE_FLEET}?` });
  await expect(question).toContainText(`${TRAILER_FLEET} stays coupled to it.`);

  await page.context().setOffline(true);
  await question.getByRole("button", { name: "End trip", exact: true }).click();
  await expect(question.getByRole("alert")).toHaveText("The trip could not be changed. Retry.");
  await page.keyboard.press("Escape");
  await expect(question).toHaveCount(0);
  await page.context().setOffline(false);
  await panel.getByRole("button", { name: "End trip", exact: true }).click();
  await expect(question).toContainText(`${TRAILER_FLEET} stays coupled to it.`);
  expect(ends, "ends sent once the network is back").toHaveLength(1);
  const { trip } = (await apiGet(page, `/api/vehicles/${horseId}/trip`)) as { trip: unknown };
  expect(trip, "the trip still runs").not.toBeNull();
  await Promise.all([
    postSucceeded(page, /^\/api\/trips\/[^/]+\/end$/),
    question.getByRole("button", { name: "End trip", exact: true }).click(),
  ]);
  await expect(panel.getByText("Not on a trip.")).toBeVisible();
  const rigs = (await apiGet(page, "/api/combinations")) as {
    motiveVehicleId: string;
    effectiveTo: string | null;
    members: { vehicleId: string }[];
  }[];
  const rig = rigs.find((r) => r.motiveVehicleId === horseId && r.effectiveTo === null);
  expect(rig?.members.map((m) => m.vehicleId)).toContain(trailerId);

  await driverPage.reload();
  await expect(driverPage.getByText("You are not on a trip.")).toBeVisible();
  expect(await apiGet(driverPage, "/api/my/vehicles", driverHeaders)).toEqual([]);
  await driverPage.close();
});
