import { randomUUID } from "node:crypto";

import { expect, test, type Locator } from "@playwright/test";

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
  jpegFromPage,
} from "../sandbox";

const RUN = uniqueRunSuffix();
const FLEET = `T152-${RUN}`;

test.beforeEach(async ({ page }) => {
  await actAsSandboxUser(page, SANDBOX_CONTROLLER);
});

async function expectLoaded(image: Locator): Promise<void> {
  await expect
    .poll(() => image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth))
    .toBeGreaterThan(0);
}

test("a driver's photograph reaches the office, once", async ({ page }) => {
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
  const position = running[0];
  await apiPost(page, `/api/vehicles/${unitId}/fitments`, {
    tyreId: tyre.id,
    positionId: position.id,
    treadMm: "16",
    mountOrientation: "UNKNOWN",
    odometer: 900,
  });

  const inspectionUuid = randomUUID();
  const submitted = await submitMinimalInspection(page, SANDBOX_DRIVER_HEADERS, {
    vehicleId: unitId,
    positionId: position.id,
    treadCount: context.config.treadReadingCount,
    client_uuid: inspectionUuid,
    task_id: task.id,
    odometer_km: 1000,
    readings: [
      {
        vehicle_id: unitId,
        position_id: position.id,
        tyre_id: tyre.id,
        pressure_kpa: null,
        treads: Array.from({ length: context.config.treadReadingCount }, (_, i) => 12 + i * 0.2),
        damage_flag: true,
        note: "e2e: cut in the sidewall",
      },
    ],
  });
  expect(submitted.status(), await submitted.text()).toBe(201);
  const { inspectionId } = (await submitted.json()) as { inspectionId: string };

  await page.goto("/");
  const jpeg = await jpegFromPage(page);
  const photoUuid = randomUUID();
  const query = new URLSearchParams({
    vehicleId: unitId,
    positionId: position.id,
    capturedAt: new Date(Date.now() - 60_000).toISOString(),
  });
  const upload = () =>
    page.request.put(`/api/inspections/${inspectionUuid}/photos/${photoUuid}?${query.toString()}`, {
      headers: { ...SANDBOX_DRIVER_HEADERS, "Content-Type": "image/jpeg" },
      data: jpeg,
    });
  const first = await upload();
  expect(first.status(), await first.text()).toBe(201);
  const again = await upload();
  expect(again.status(), await again.text()).toBe(200);

  await page.goto(`/fleet/units/${unitId}/inspections/${inspectionId}`);
  const show = page.getByRole("button", { name: "Show 1 photo" });
  await expect(show).toHaveAttribute("aria-expanded", "false");
  await show.click();
  const shelf = page.getByRole("region", { name: "Photographs" });
  const opener = shelf.getByRole("button", { name: `Open photo: Position ${position.code}` });
  await expect(opener).toHaveCount(1);
  await expectLoaded(opener.locator("img"));

  await page.goto("/exceptions?rule=FR-EXC-028");
  const raised = page
    .getByRole("row")
    .filter({ has: page.getByRole("link", { name: FLEET, exact: true }) });
  await expect(raised).toHaveCount(1);
  await raised.getByRole("link", { name: /Damage reported/ }).click();
  const card = page.getByRole("region", { name: "Photographs" });
  await expectLoaded(card.getByRole("button", { name: /^Open photo: / }).locator("img"));
});
