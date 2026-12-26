import { expect, test } from "@playwright/test";

import { actAsUser } from "./admin";
import {
  apiGet,
  apiPost,
  configFor,
  createUnit,
  nominateSandboxDriver,
  posted,
  submitMinimalInspection,
  ACTOR,
  CONTROLLER,
  DRIVER_ACTOR,
  type AxleConfiguration,
  type CaptureContext,
} from "./sandbox";

test.describe.configure({ mode: "serial" });

test.skip(
  ({ browserName, isMobile }) => browserName !== "chromium" || isMobile,
  "a writing spec runs on one project; this is the fleet screen, judged at desktop size",
);

const RUN = Date.now().toString().slice(-6);
const HORSE_FLEET = `O6H-${RUN}`;
const KEPT_FLEET = `O6A-${RUN}`;
const DROPPED_FLEET = `O6B-${RUN}`;
const SPARE_HORSE_FLEET = `O6X-${RUN}`;

test.beforeEach(async ({ page }) => {
  await actAsUser(page, CONTROLLER);
});

test("a controller applies the difference a driver reported", async ({ page }) => {
  const configs = (await apiGet(page, "/api/axle-configurations")) as AxleConfiguration[];
  const horseConfig = configFor(configs, "HORSE_6X4");
  const trailerConfig = configFor(configs, "TRAILER_2AXLE");

  const horseId = await createUnit(page, HORSE_FLEET, "HORSE", horseConfig);
  const keptId = await createUnit(page, KEPT_FLEET, "TRAILER", trailerConfig);
  const droppedId = await createUnit(page, DROPPED_FLEET, "TRAILER", trailerConfig);
  const spareHorseId = await createUnit(page, SPARE_HORSE_FLEET, "HORSE", horseConfig);

  const task = await nominateSandboxDriver(page, horseId);

  const rig = (await apiPost(page, "/api/combinations", {
    motiveVehicleId: horseId,
    towed: [{ vehicleId: keptId }, { vehicleId: droppedId }],
  })) as { id: string; effectiveFrom: string };

  const captureContext = (await apiGet(
    page,
    `/api/capture/vehicles/${horseId}`,
    DRIVER_ACTOR,
  )) as CaptureContext;
  const running = captureContext.positions.filter((p) => !p.isSpare);
  expect(running, `no running position on ${HORSE_FLEET}`).not.toHaveLength(0);
  const treadCount = captureContext.config.treadReadingCount;

  const submitted = await submitMinimalInspection(page, DRIVER_ACTOR, {
    vehicleId: horseId,
    positionId: running[0].id,
    treadCount,
    combination_id: rig.id,
    observed_member_vehicle_ids: [horseId, keptId],
    task_id: task.id,
    started_at: rig.effectiveFrom,
  });
  expect(submitted.status(), await submitted.text()).toBe(201);

  await page.goto("/fleet/rigs");
  const card = page
    .getByRole("listitem")
    .filter({ hasText: `was not coupled to ${HORSE_FLEET}'s rig` });
  await expect(card).toContainText(DROPPED_FLEET);
  await card.getByLabel("Note").fill("checked the yard");
  await Promise.all([
    posted(page, /^\/api\/combinations\/observations\/[^/]+\/apply$/),
    card.getByRole("button", { name: "Apply", exact: true }).click(),
  ]);

  await expect(card).toHaveCount(0);

  const untilHeader = page.getByRole("columnheader", { name: "Until", exact: true });
  const openTable = page.getByRole("table").filter({ hasNot: untilHeader });
  const openRow = openTable.getByRole("row").filter({ hasText: HORSE_FLEET });
  await expect(openRow.getByRole("cell").first()).toHaveText(`${HORSE_FLEET} › ${KEPT_FLEET}`);

  const freed = await page.request.post("/api/combinations", {
    headers: ACTOR,
    data: { motiveVehicleId: spareHorseId, towed: [{ vehicleId: droppedId }] },
  });
  expect(freed.status(), await freed.text()).toBe(201);
});
