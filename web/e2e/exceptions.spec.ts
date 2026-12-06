import { expect, test, type Page } from "@playwright/test";

import { actAsUser } from "./admin";
import {
  apiGet,
  apiPost,
  configFor,
  createUnit,
  nominateSandboxDriver,
  sandboxCatalogue,
  sandboxDepot,
  submitMinimalInspection,
  CONTROLLER,
  DRIVER_ACTOR,
  type AxleConfiguration,
} from "./sandbox";

// TYRE-243: a controller works one exception from raise to close
// (FR-EXC-009, FR-EXC-011). Sandbox Fleet, never BAC (TYRE-80), on a unit
// this run creates. Serial, and Chromium desktop only (rigs.spec.ts says
// why).
test.describe.configure({ mode: "serial" });

test.skip(
  ({ browserName, isMobile }) => browserName !== "chromium" || isMobile,
  "a writing spec runs on one project; this is the fleet screen, judged at desktop size",
);

// Unique per run: DR-003 refuses a reused fleet number.
const RUN = Date.now().toString().slice(-6);
const FLEET = `T243-${RUN}`;

interface Context {
  positions: { id: string; code: string; isSpare: boolean }[];
  config: { treadReadingCount: number };
}

test.beforeEach(async ({ page }) => {
  await actAsUser(page, CONTROLLER);
});

// The list's row for this run's unit, by its fleet number.
function unitRow(page: Page) {
  return page
    .getByRole("row")
    .filter({ has: page.getByRole("link", { name: FLEET, exact: true }) });
}

test("a controller works a damage exception from raise to close", async ({ page }) => {
  // Setup through the API: the capture walk is capture.spec.ts's.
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
  const context = (await apiGet(page, `/api/capture/vehicles/${unitId}`, DRIVER_ACTOR)) as Context;
  const running = context.positions.filter((p) => !p.isSpare);
  expect(running, `no running position on ${FLEET}`).not.toHaveLength(0);
  await apiPost(page, `/api/vehicles/${unitId}/fitments`, {
    tyreId: tyre.id,
    positionId: running[0].id,
    treadMm: "16",
    mountOrientation: "UNKNOWN",
    odometer: 900,
  });

  // FR-EXC-028 is raised only for a reading that names its tyre and flags
  // damage (000045), so no threshold is typed here. Red team round 2 M2.
  const submitted = await submitMinimalInspection(page, DRIVER_ACTOR, {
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

  await page.goto("/exceptions?mine=true");
  await expect(unitRow(page)).toHaveCount(1);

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

  // An absence is asserted only once the list has loaded: the table names
  // its loading in a status line from the page's first render.
  await page.goto("/exceptions");
  await expect(page.getByRole("heading", { level: 1, name: "Exceptions" })).toBeVisible();
  await expect(page.getByText("Loading Exceptions")).toHaveCount(0);
  await expect(unitRow(page)).toHaveCount(0);
  await page.goto("/exceptions?status=closed");
  await expect(unitRow(page)).toHaveCount(1);
});
