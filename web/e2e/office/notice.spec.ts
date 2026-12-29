import { expect, test } from "@playwright/test";

import { actAsSandboxUser } from "../admin";
import { everyReadFails, lookAgain, noticeOf } from "../failedReads";
import { isDrawn, purchaseDateAtTheFoot } from "../fieldAtTheFoot";
import {
  apiGet,
  configFor,
  createUnit,
  nominateSandboxDriver,
  SANDBOX_CONTROLLER,
  SANDBOX_DRIVER_HEADERS,
  submitMinimalInspection,
  uniqueRunSuffix,
  type AxleConfiguration,
  type CaptureContext,
} from "../sandbox";

test.beforeEach(async ({ page }) => {
  await actAsSandboxUser(page, SANDBOX_CONTROLLER);
});

for (const [width, height] of [
  [844, 390],
  [683, 325],
  [640, 400],
  [427, 267],
  [320, 256],
  [320, 200],
] as const) {
  test(`the notice leaves the page and the field clear, ${width} by ${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    const field = await purchaseDateAtTheFoot(page);
    await everyReadFails(page, { except: "/api/tyre-price-estimate" });
    const notice = noticeOf(page);
    await expect(notice).toBeInViewport({ ratio: 1, timeout: 15_000 });
    await expect.poll(() => isDrawn(field)).toBe(true);
  });
}

for (const [width, height] of [
  [390, 844],
  [427, 267],
] as const) {
  test(`the field that has the focus stays clear when a sentence comes in above it, ${width} by ${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    const field = await purchaseDateAtTheFoot(page);
    let sayPrice = (): void => undefined;
    const heldBack = new Promise<void>((resolve) => (sayPrice = resolve));
    await page.route("**/api/**", (route) => route.fulfill({ status: 500, json: {} }));
    await page.route("**/api/tyre-price-estimate**", async (route) => {
      await heldBack;
      return route.fulfill({ status: 500, json: {} });
    });
    await lookAgain(page);
    await expect(noticeOf(page)).toBeInViewport({ timeout: 15_000 });
    await expect.poll(() => isDrawn(field)).toBe(true);
    sayPrice();
    await expect(page.getByText(/list price/i).first()).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => isDrawn(field)).toBe(true);
  });
}

for (const [width, height] of [
  [1440, 900],
  [390, 844],
  [844, 390],
  [320, 256],
] as const) {
  test(`a failed read of the page behind moves nothing in a question, and is said when it closes, ${width} by ${height}`, async ({
    page,
  }) => {
    const configs = (await apiGet(page, "/api/axle-configurations")) as AxleConfiguration[];
    const truck = `N531-${width}-${uniqueRunSuffix()}`;
    const unitId = await createUnit(page, truck, "HORSE", configFor(configs, "HORSE_6X4"));
    const task = await nominateSandboxDriver(page, unitId);
    const context = (await apiGet(
      page,
      `/api/capture/vehicles/${unitId}`,
      SANDBOX_DRIVER_HEADERS,
    )) as CaptureContext;
    const sent = await submitMinimalInspection(page, SANDBOX_DRIVER_HEADERS, {
      vehicleId: unitId,
      positionId: context.positions[0].id,
      treadCount: context.config.treadReadingCount,
      task_id: task.id,
      odometer_km: 1000,
    });
    const { inspectionId } = (await sent.json()) as { inspectionId: string };

    await page.setViewportSize({ width, height });
    await page.goto(`/fleet/units/${unitId}/inspections/${inspectionId}`);
    await page.getByRole("button", { name: "Void inspection" }).click();
    const question = page.getByRole("dialog");
    const reason = question.getByRole("textbox", { name: "Reason" });
    await reason.fill("Wrong truck");
    await question.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    const places = () =>
      question.evaluate((el) =>
        [el, ...Array.from(el.querySelectorAll("*"))].map((part) => {
          const { top, bottom } = part.getBoundingClientRect();
          return [Math.round(top), Math.round(bottom)];
        }),
      );
    const before = await places();

    let answered = 0;
    page.on("response", (res) => {
      if (res.status() === 500 && res.url().includes(inspectionId)) answered += 1;
    });
    await everyReadFails(page);
    await expect.poll(() => answered, { timeout: 15_000 }).toBeGreaterThan(3);
    expect(await places()).toEqual(before);
    await expect(reason).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(noticeOf(page)).toBeInViewport({ ratio: 1 });
    expect(await isDrawn(page.getByRole("button", { name: "Void inspection" }))).toBe(true);
  });
}
