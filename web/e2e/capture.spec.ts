import { expect, test, type Page } from "@playwright/test";

import {
  actAsDriver,
  assignedVehicle,
  HEADERS,
  scheduleTask,
  standingTask,
  STANDING_DUE_ON,
} from "./driver";
import {
  captureAll,
  capturePosition,
  captureUnit,
  done,
  startHere,
  startInspection,
  submit,
} from "./captureSteps";

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ page }) => {
  await actAsDriver(page);
});

const failed = (page: Page) =>
  page
    .locator("main")
    .getByRole("alert")
    .filter({ has: page.getByRole("heading") });

interface CaptureContextBody {
  combination: { members: { vehicleId: string }[] } | null;
  positions: { previousGoverningMm: number | null }[];
  config: { removalThresholdMm: number };
}

test("a driver starts from My inspections, captures a whole vehicle, sees it confirmed, and agrees with the database", async ({
  page,
  request,
}) => {
  const horse = await assignedVehicle(request, "HORSE");
  const task = await scheduleTask(request, horse.id);
  await page.goto("/my");
  await page
    .getByRole("link", { name: /^HORSE, due / })
    .filter({ hasNotText: STANDING_DUE_ON.slice(0, 4) })
    .click();
  await expect(page).toHaveURL(new RegExp(`/capture/${horse.id}\\?taskId=${task.id}$`));
  await startHere(page, "solo");

  const total = await captureAll(page, [["3"], ["3"], ["4"]]);

  await page.getByRole("button", { name: /review and submit/i }).click();
  const flagged = await page.locator("[data-warning-code='FR-INS-036']").count();
  expect(flagged).toBe(1);
  await page.getByRole("button", { name: /submit inspection/i }).click();

  await expect(done(page)).toContainText(/sent|recorded/i);

  const res = await request.get(`/api/capture/vehicles/${horse.id}`, { headers: HEADERS });
  const ctx = (await res.json()) as CaptureContextBody;
  const below = ctx.positions.filter(
    (p) => p.previousGoverningMm !== null && p.previousGoverningMm <= ctx.config.removalThresholdMm,
  ).length;

  expect(below).toBe(flagged);
  expect(total).toBe(ctx.positions.length);
});

test("capture continues with the network cut and syncs on reconnect", async ({
  page,
  context,
  request,
}) => {
  const horse = await assignedVehicle(request, "HORSE");
  const link = await assignedVehicle(request, "LINK12");
  const task = await scheduleTask(request, link.id);
  await startInspection(page, { vehicleId: horse.id, taskId: task.id, rig: { keep: "LINK12" } });

  await context.setOffline(true);
  expect(await captureUnit(page, "LINK12")).toBeGreaterThan(0);
  const tally = (fleet: string) => page.getByRole("listitem").filter({ hasText: fleet });
  await expect(tally("LINK12")).toContainText("all done");
  await expect(tally("HORSE")).not.toContainText("all done");
  await submit(page);

  await expect(done(page)).toContainText(/saved|will send/i);
  await expect(page.getByText(/waiting to send/i)).toBeVisible();

  await context.setOffline(false);
  await page.getByRole("button", { name: /sync now/i }).click();
  await expect(page.getByText(/waiting to send/i)).toBeHidden();
  await expect(page.getByText(/needs the office/i)).toBeHidden();
});

test("an inspection survives a browser restart mid-capture", async ({ page, request }) => {
  const horse = await assignedVehicle(request, "HORSE");
  const task = await standingTask(request);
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

test("a held inspection is one tap from Today", async ({ page, request }) => {
  const horse = await assignedVehicle(request, "HORSE");
  const task = await standingTask(request);
  await startInspection(page, { vehicleId: horse.id, taskId: task.id });
  await page.locator("[data-position-id]").first().click();
  await capturePosition(page);

  await page.goto("/my");
  const open = page.getByRole("region", { name: "Open on this phone" });
  await expect(open.getByText("HORSE", { exact: true })).toBeVisible();
  const go = page.getByRole("link", { name: /^Continue HORSE/ });
  await expect(open.getByRole("link", { name: /^Continue/ })).toHaveCount(0);
  await go.click();

  await expect(page).toHaveURL(new RegExp(`/capture/${horse.id}\\?taskId=${task.id}$`));
  await expect(page.getByRole("heading", { name: /^1 of/ })).toBeVisible();
  await expect(page.getByText(/^Started /)).toBeVisible();
});

test("a rig walks as one sequence and attributes every reading to its own unit", async ({
  page,
  context,
  request,
}) => {
  test.setTimeout(180_000);

  const horse = await assignedVehicle(request, "HORSE");
  const task = await standingTask(request);
  await startInspection(page, { vehicleId: horse.id, taskId: task.id, rig: "whole" });

  const res = await request.get(`/api/capture/vehicles/${horse.id}`, { headers: HEADERS });
  const combination = ((await res.json()) as CaptureContextBody).combination;
  expect(combination?.members).toHaveLength(3);

  const total = await captureAll(page);
  expect(total).toBe(29);

  const running = await page.getByRole("button", { name: /^Position \d+,/ }).count();
  expect(running).toBe(26);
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

test("a second inspection inside the window is refused permanently", async ({ page, request }) => {
  const horse = await assignedVehicle(request, "HORSE");
  const task = await standingTask(request);
  await startInspection(page, { vehicleId: horse.id, taskId: task.id });
  await captureAll(page);
  await submit(page);

  await expect(failed(page)).toContainText(/already inspected/i);
  await expect(failed(page)).toContainText(/saved/i);

  await expect(page.getByText(/waiting to send/i)).toBeHidden();
  await expect(page.getByRole("status").getByText(/needs the office/i)).toBeVisible();
});
