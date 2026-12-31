import { expect, test, type Locator, type Page } from "@playwright/test";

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

const SCREENS = [
  { width: 1440, height: 900, drawnAs: "table" },
  { width: 1280, height: 800, drawnAs: "table" },
  { width: 390, height: 844, drawnAs: "list" },
] as const;

test.beforeEach(async ({ page }) => {
  await actAsSandboxUser(page, SANDBOX_CONTROLLER);
});

async function horseToInspect(page: Page, fleetNumber: string) {
  const configs = (await apiGet(page, "/api/axle-configurations")) as AxleConfiguration[];
  const unitId = await createUnit(page, fleetNumber, "HORSE", configFor(configs, "HORSE_6X4"));
  const task = await nominateSandboxDriver(page, unitId);
  const context = (await apiGet(
    page,
    `/api/capture/vehicles/${unitId}`,
    SANDBOX_DRIVER_HEADERS,
  )) as CaptureContext;
  return { unitId, task, context };
}

function figuresOutsideTheirCell(readings: Locator) {
  return readings.evaluate((region) => {
    const figures: string[] = [];
    const outside: string[] = [];
    const texts = document.createTreeWalker(region, NodeFilter.SHOW_TEXT);
    for (let text = texts.nextNode(); text !== null; text = texts.nextNode()) {
      const figure = text.textContent ?? "";
      if (!/\d\.\d/.test(figure)) continue;
      figures.push(figure);
      const range = document.createRange();
      range.selectNodeContents(text);
      const drawn = range.getBoundingClientRect();
      for (let box = text.parentElement; box !== null && box !== region; box = box.parentElement) {
        if (getComputedStyle(box).display === "inline") continue;
        const { left, right } = box.getBoundingClientRect();
        if (drawn.left < left || drawn.right > right) {
          outside.push(figure);
          break;
        }
      }
    }
    return { figures, outside };
  });
}

test("a controller reads a submitted inspection and voids it", async ({ page }) => {
  const { unitId, task, context } = await horseToInspect(page, FLEET);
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

test("every figure of a reading stays inside its cell, and only a side on record has names", async ({
  page,
}) => {
  const { unitId, task, context } = await horseToInspect(page, `T523-${RUN}`);
  const submitted = await submitMinimalInspection(page, SANDBOX_DRIVER_HEADERS, {
    vehicleId: unitId,
    positionId: context.positions[0].id,
    treadCount: context.config.treadReadingCount,
    task_id: task.id,
    odometer_km: 1000,
    readings: context.positions.map((position) => ({
      vehicle_id: unitId,
      position_id: position.id,
      tyre_id: null,
      pressure_kpa: 800,
      treads: [10.5, 11, 12.5],
    })),
  });
  expect(submitted.status(), await submitted.text()).toBe(201);
  const { inspectionId } = (await submitted.json()) as { inspectionId: string };

  await page.goto(`/fleet/units/${unitId}/inspections/${inspectionId}`);
  const readings = page.getByRole("region", { name: "Readings", exact: true });
  const readingAt = (code: string) =>
    readings
      .getByRole("row")
      .filter({ has: page.getByRole("rowheader", { name: code, exact: true }) })
      .or(
        readings
          .getByRole("listitem")
          .filter({ has: page.getByRole("heading", { name: code, exact: true }) }),
      );
  const wheel = (side: string | null) => {
    const found = context.positions.find((p) => p.side === side && p.isSpare === (side === null));
    if (found === undefined) throw new Error(`no wheel with side ${side} on the truck`);
    return readingAt(found.code);
  };

  for (const { width, height, drawnAs } of SCREENS) {
    await test.step(`${width} wide`, async () => {
      await page.setViewportSize({ width, height });
      await expect(readings.getByRole(drawnAs)).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const { figures, outside } = await figuresOutsideTheirCell(readings);
      expect(figures.length).toBeGreaterThanOrEqual(3 * context.positions.length);
      expect(outside).toEqual([]);
      await expect(wheel("LEFT")).toContainText("Outer 10.5 lowest, centre 11.0, inner 12.5 mm");
      await expect(wheel("RIGHT")).toContainText("Outer 12.5, centre 11.0, inner 10.5 mm lowest");
      await expect(wheel(null)).toContainText("1: 10.5 lowest, ");
      await expect(wheel(null)).not.toContainText(/outer|centre|inner/i);
    });
  }
});
