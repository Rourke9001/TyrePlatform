import { expect, test, type Page } from "@playwright/test";

import { actAsSandboxUser } from "../admin";
import {
  captureAll,
  capturePosition,
  captureUnit,
  done,
  startHere,
  startInspection,
  submit,
} from "../captureSteps";
import {
  apiGet,
  apiPost,
  configFor,
  createUnit,
  nominateSandboxDriver,
  submitMinimalInspection,
  uniqueRunSuffix,
  SANDBOX_CONTROLLER_HEADERS,
  SANDBOX_DRIVER_HEADERS,
  SANDBOX_DRIVER,
  type AxleConfiguration,
} from "../sandbox";

const RUN = uniqueRunSuffix();
const WALK_TIMEOUT_MS = 120_000;
const BELOW_THRESHOLD_TREADS = [["3"], ["3"], ["4"]];
const RUNNING_POSITIONS = 26;
const SPARES = 3;

test.beforeEach(async ({ page }) => {
  await actAsSandboxUser(page, SANDBOX_DRIVER);
});

const failedSubmitBanner = (page: Page) =>
  page
    .locator("main")
    .getByRole("alert")
    .filter({ has: page.getByRole("heading") });

interface CaptureContextBody {
  combination: { members: { vehicleId: string }[] } | null;
  positions: { id: string; previousGoverningMm: number | null }[];
  config: { removalThresholdMm: number; treadReadingCount: number };
}

interface Unit {
  id: string;
  fleet: string;
}

async function captureContextOf(page: Page, unit: Unit): Promise<CaptureContextBody> {
  return (await apiGet(
    page,
    `/api/capture/vehicles/${unit.id}`,
    SANDBOX_CONTROLLER_HEADERS,
  )) as CaptureContextBody;
}

async function unitOf(page: Page, label: string, kind: "HORSE" | "TRAILER"): Promise<Unit> {
  const configs = (await apiGet(page, "/api/axle-configurations")) as AxleConfiguration[];
  const fleet = `CP${label}-${RUN}`;
  const code = kind === "HORSE" ? "HORSE_6X4" : "TRAILER_2AXLE";
  return { id: await createUnit(page, fleet, kind, configFor(configs, code)), fleet };
}

async function rigOf(page: Page, label: string): Promise<{ horse: Unit; trailers: Unit[] }> {
  const horse = await unitOf(page, `${label}H`, "HORSE");
  const trailers = [
    await unitOf(page, `${label}A`, "TRAILER"),
    await unitOf(page, `${label}B`, "TRAILER"),
  ];
  await apiPost(page, "/api/combinations", {
    motiveVehicleId: horse.id,
    towed: trailers.map((t) => ({ vehicleId: t.id })),
  });
  return { horse, trailers };
}

test("a driver starts from My inspections, captures a whole vehicle, sees it confirmed, and agrees with the database", async ({
  page,
}) => {
  test.setTimeout(WALK_TIMEOUT_MS);
  const horse = await unitOf(page, "S", "HORSE");
  const task = await nominateSandboxDriver(page, horse.id);
  await page.goto("/my");
  await page.getByRole("link", { name: new RegExp(`^${horse.fleet}, due `) }).click();
  await expect(page).toHaveURL(new RegExp(`/capture/${horse.id}\\?taskId=${task.id}$`));
  await startHere(page);

  const total = await captureAll(page, BELOW_THRESHOLD_TREADS);

  await page.getByRole("button", { name: /review and submit/i }).click();
  const flagged = await page.locator("[data-warning-code='FR-INS-036']").count();
  expect(flagged).toBe(1);
  await page.getByRole("button", { name: /submit inspection/i }).click();

  await expect(done(page)).toContainText(/sent|recorded/i);

  const ctx = await captureContextOf(page, horse);
  const below = ctx.positions.filter(
    (p) => p.previousGoverningMm !== null && p.previousGoverningMm <= ctx.config.removalThresholdMm,
  ).length;

  expect(below).toBe(flagged);
  expect(total).toBe(ctx.positions.length);
});

test("capture continues with the network cut and syncs on reconnect", async ({ page, context }) => {
  test.setTimeout(WALK_TIMEOUT_MS);
  const { horse, trailers } = await rigOf(page, "O");
  const trailer = trailers[1];
  await nominateSandboxDriver(page, horse.id);
  const task = await nominateSandboxDriver(page, trailer.id);
  await startInspection(page, {
    vehicleId: horse.id,
    taskId: task.id,
    rig: { keepOnlyTrailer: trailer.fleet },
  });

  await context.setOffline(true);
  expect(await captureUnit(page, trailer.fleet)).toBeGreaterThan(0);
  const tally = (fleet: string) => page.getByRole("listitem").filter({ hasText: fleet });
  await expect(tally(trailer.fleet)).toContainText("all done");
  await expect(tally(horse.fleet)).not.toContainText("all done");
  await submit(page);

  await expect(done(page)).toContainText(/saved|will send/i);
  await expect(page.getByText(/waiting to send/i)).toBeVisible();

  await context.setOffline(false);
  await page.getByRole("button", { name: /sync now/i }).click();
  await expect(page.getByText(/waiting to send/i)).toBeHidden();
  await expect(page.getByText(/needs the office/i)).toBeHidden();
});

test("an inspection survives a browser restart mid-capture", async ({ page }) => {
  const horse = await unitOf(page, "R", "HORSE");
  const task = await nominateSandboxDriver(page, horse.id);
  await startInspection(page, { vehicleId: horse.id, taskId: task.id });
  await page.locator("[data-position-id]").first().click();
  await capturePosition(page);
  await capturePosition(page);
  await capturePosition(page);

  await page.reload();

  await expect(page.getByText(/3 of/i)).toBeVisible();
  await page.locator("[data-position-id]").first().click();
  await expect(
    page.getByLabel(/Tread reading 1 of 3/).getByText("13", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText(/^Started /)).toBeVisible();
});

test("a held inspection is one tap from Today", async ({ page }) => {
  const horse = await unitOf(page, "T", "HORSE");
  const task = await nominateSandboxDriver(page, horse.id);
  await startInspection(page, { vehicleId: horse.id, taskId: task.id });
  await page.locator("[data-position-id]").first().click();
  await capturePosition(page);

  await page.goto("/my");
  const open = page.getByRole("region", { name: "Open on this phone" });
  await expect(open.getByText(horse.fleet, { exact: true })).toBeVisible();
  const go = page.getByRole("link", { name: `Continue ${horse.fleet}` });
  await expect(open.getByRole("link", { name: /^Continue/ })).toHaveCount(0);
  await go.click();

  await expect(page).toHaveURL(new RegExp(`/capture/${horse.id}\\?taskId=${task.id}$`));
  await expect(page.getByRole("heading", { name: /^1 of/ })).toBeVisible();
  await expect(page.getByText(/^Started /)).toBeVisible();
});

test("a rig walks as one sequence and attributes every reading to its own unit", async ({
  page,
  context,
}) => {
  test.setTimeout(180_000);

  const { horse, trailers } = await rigOf(page, "W");
  const task = await nominateSandboxDriver(page, horse.id);
  await startInspection(page, { vehicleId: horse.id, taskId: task.id, rig: "all-units" });

  const { combination } = await captureContextOf(page, horse);
  expect(combination?.members.map((m) => m.vehicleId)).toEqual([
    horse.id,
    ...trailers.map((t) => t.id),
  ]);

  const total = await captureAll(page);
  expect(total).toBe(RUNNING_POSITIONS + SPARES);

  const running = await page.getByRole("button", { name: /^Position \d+,/ }).count();
  expect(running).toBe(RUNNING_POSITIONS);
  await expect(page.getByRole("button", { name: /^Position 1,/ })).toBeVisible();
  await expect(
    page.getByRole("button", { name: new RegExp(`^Position ${running},`) }),
  ).toBeVisible();

  await context.setOffline(true);
  await submit(page);
  await expect(done(page)).toContainText(/saved|will send/i);

  const queued = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("tyre-capture");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return await new Promise<unknown[]>((resolve) => {
      const all = db.transaction("outbox").objectStore("outbox").getAll();
      all.onsuccess = () => resolve(all.result);
    });
  });

  const payload = (queued as { payload: { readings: Record<string, unknown>[] } }[])[0].payload;
  const units = new Set(payload.readings.map((r) => r.vehicle_id as string));
  expect(units.size).toBe(combination?.members.length);
  for (const member of combination?.members ?? []) {
    expect(units.has(member.vehicleId)).toBe(true);
  }

  expect(JSON.stringify(payload)).not.toMatch(/rig_position|"sequence"/);
  expect(Object.keys(payload.readings[0]).sort()).toEqual([
    "damage_flag",
    "damage_type",
    "granularity_mm",
    "note",
    "position_id",
    "pressure_kpa",
    "pressure_temperature",
    "seconds",
    "treads",
    "tyre_differs",
    "tyre_id",
    "vehicle_id",
    "warnings",
  ]);
});

test("a second inspection inside the window is refused permanently", async ({ page }) => {
  test.setTimeout(WALK_TIMEOUT_MS);
  const horse = await unitOf(page, "D", "HORSE");
  const first = await nominateSandboxDriver(page, horse.id);
  const { positions, config } = await captureContextOf(page, horse);
  const earlier = await submitMinimalInspection(page, SANDBOX_DRIVER_HEADERS, {
    vehicleId: horse.id,
    positionId: positions[0].id,
    treadCount: config.treadReadingCount,
    task_id: first.id,
  });
  expect(earlier.status(), await earlier.text()).toBe(201);
  const task = await nominateSandboxDriver(page, horse.id);
  await startInspection(page, { vehicleId: horse.id, taskId: task.id });
  await captureAll(page);
  await submit(page);

  await expect(failedSubmitBanner(page)).toContainText(/already inspected/i);
  await expect(failedSubmitBanner(page)).toContainText(/saved/i);

  await expect(page.getByText(/waiting to send/i)).toBeHidden();
  await expect(page.getByRole("status").getByText(/needs the office/i)).toBeVisible();
});
