import { expect, test, type Locator, type Page } from "@playwright/test";

import { actAsSandboxUser } from "../admin";
import {
  apiGet,
  configFor,
  createUnit,
  nominateSandboxDriver,
  SANDBOX_CONTROLLER,
  SANDBOX_DRIVER_HEADERS,
  SANDBOX_PATTERN,
  SANDBOX_SIZE,
  submitMinimalInspection,
  uniqueRunSuffix,
  type AxleConfiguration,
  type CaptureContext,
} from "../sandbox";

test.beforeEach(async ({ page }) => {
  await actAsSandboxUser(page, SANDBOX_CONTROLLER);
});

const lookAgain = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));

async function everyReadFails(page: Page, { except = "" } = {}): Promise<void> {
  await page.route(
    ({ pathname }) => pathname.startsWith("/api/") && pathname !== except,
    (route) => route.fulfill({ status: 500, json: {} }),
  );
  await lookAgain(page);
}

const noticeOf = (place: Page | Locator) =>
  place.getByRole("alert").filter({ hasText: "What you see was read" });

async function placeOf(target: Locator) {
  const box = await target.boundingBox();
  if (box === null) throw new Error("it has no box on screen");
  const { y, height } = box;
  return { top: Math.round(y), bottom: Math.round(y + height) };
}

const isDrawn = (field: Locator, from: "its first line" | "whole" = "whole") =>
  field.evaluate((el, from) => {
    const { left, right, top, bottom } = el.getBoundingClientRect();
    return (from === "whole" ? [top + 4, bottom - 4] : [top + 4, top + 16]).every((y) => {
      const drawn = document.elementFromPoint((left + right) / 2, y);
      return drawn !== null && el.contains(drawn);
    });
  }, from);

async function purchaseDateAtTheFoot(page: Page): Promise<Locator> {
  await page.goto("/fleet/tyres/new");
  await page.getByLabel("Size", { exact: true }).selectOption({ label: SANDBOX_SIZE });
  await page.getByLabel("Pattern", { exact: true }).selectOption({ label: SANDBOX_PATTERN });
  const field = page.getByLabel("Purchase date");
  await field.focus();
  await field.evaluate((el) =>
    window.scrollBy(0, el.getBoundingClientRect().bottom - window.innerHeight + 8),
  );
  return field;
}

for (const [width, height, sticks] of [
  [844, 390, true],
  [640, 400, true],
  [427, 267, false],
  [320, 256, false],
] as const) {
  test(`the notice leaves the page and the field clear, ${width} by ${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    const field = await purchaseDateAtTheFoot(page);
    await everyReadFails(page, { except: "/api/tyre-price-estimate" });
    const notice = noticeOf(page);
    await expect(notice).toBeAttached({ timeout: 15_000 });
    if (sticks) await expect(notice).toBeInViewport({ ratio: 1 });
    await expect.poll(() => isDrawn(field)).toBe(true);
    await notice.scrollIntoViewIfNeeded();
    await expect(notice).toBeInViewport();
  });
}

test("the field that has the focus stays clear when a sentence comes in above it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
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

for (const [width, height] of [
  [1440, 900],
  [390, 844],
  [844, 390],
  [320, 256],
] as const) {
  test(`nothing moves under the finger when the notice comes into a question, ${width} by ${height}`, async ({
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
    const keep = question.getByRole("button", { name: "Keep it" });
    const act = question.getByRole("button", { name: "Void inspection" });
    const reason = question.getByRole("textbox", { name: "Reason" });
    await reason.fill("Wrong truck");
    await question.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    const places = async () => ({
      question: (await placeOf(question)).top,
      keep: await placeOf(keep),
      act: await placeOf(act),
    });
    const before = await places();

    await everyReadFails(page);
    const notice = noticeOf(question);
    await expect(notice).toBeVisible({ timeout: 15_000 });
    expect(await places()).toEqual(before);
    for (const button of [keep, act]) await expect(button).toBeInViewport({ ratio: 1 });
    const says = notice.getByText("We could not check this inspection.");
    expect(await isDrawn(says, "its first line")).toBe(true);
    await expect(reason).toBeFocused();
    await expect(reason).toBeInViewport();
  });
}
