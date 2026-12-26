import { expect, type Locator, type Page } from "@playwright/test";

import { actAsSandboxUser } from "./admin";
import { SANDBOX_DRIVER } from "./sandbox";

export const GLOVE_PX = 56;

export const TREADS = [
  ["1", "3"],
  ["1", "3"],
  ["1", "4"],
];
export const PRESSURE = ["8", "0", "0"];

export type Rig = "motive-only" | "all-units" | { keepOnlyTrailer: string };

export async function openMyInspections(page: Page) {
  await actAsSandboxUser(page, SANDBOX_DRIVER);
  await page.goto("/my");
  await expect(
    page.getByRole("heading", { level: 1, name: /^(Morning|Afternoon|Evening)\b/ }),
  ).toBeVisible();
  await expect(page.getByText("Loading…")).toHaveCount(0);
}

export async function startInspection(
  page: Page,
  at: { vehicleId: string; taskId: string; rig?: Rig },
) {
  await page.goto(`/capture/${at.vehicleId}?taskId=${at.taskId}`);
  await startHere(page, at.rig);
}

export async function startHere(page: Page, rig: Rig = "motive-only") {
  const start = page.getByRole("button", { name: /start inspection/i });
  // Playwright's all() does not wait. Called before the page loads, it finds no
  // checkboxes and the whole rig starts.
  await expect(start).toBeVisible();
  if (rig !== "all-units") {
    const keep = rig === "motive-only" ? null : rig.keepOnlyTrailer;
    for (const box of await page.getByRole("checkbox", { disabled: false }).all()) {
      const kept = keep !== null && (await box.locator("..").innerText()).includes(keep);
      if (!kept && (await box.isChecked())) await box.uncheck();
    }
    await expect(page.getByRole("checkbox", { disabled: false, checked: true })).toHaveCount(
      keep === null ? 0 : 1,
    );
  }
  await start.click();
}

async function waitForAutoAdvanceOrPressNext(page: Page, next: Locator) {
  try {
    await expect(next).toHaveAttribute("aria-current", "true", { timeout: 500 });
  } catch {
    await page.getByRole("button", { name: /next ›/i }).click();
    await expect(next).toHaveAttribute("aria-current", "true");
  }
}

async function enterField(page: Page, digits: string[], next: Locator) {
  for (const d of digits) {
    await page.getByRole("button", { name: d, exact: true }).click();
  }
  await waitForAutoAdvanceOrPressNext(page, next);
}

const openSheet = (page: Page, named: string) => page.getByRole("region", { name: named });

export async function capturePosition(page: Page, treads: string[][] = TREADS) {
  const named = await page
    .getByRole("region", { name: /^Position \d|^Spare, / })
    .getAttribute("aria-label");
  if (named === null) throw new Error("no position sheet is open");
  const field = (n: number) => page.getByLabel(`Tread reading ${n} of ${treads.length}`);
  await enterField(page, treads[0], field(2));
  await enterField(page, treads[1], field(3));
  await enterField(page, treads[2], page.getByLabel("Pressure"));
  for (const d of PRESSURE) {
    await page.getByRole("button", { name: d, exact: true }).click();
  }
  const sheet = openSheet(page, named);
  const answer = page.getByRole("button", { name: /seen it ›/i });
  await expect
    .poll(async () => (await sheet.count()) === 0 || (await answer.count()) > 0)
    .toBe(true);
  if ((await answer.count()) > 0) await answer.click();
  await expect(sheet).toBeHidden();
}

export async function captureAll(page: Page, first: string[][] = TREADS): Promise<number> {
  await expect(page.locator("[data-position-id]").first()).toBeVisible();
  const total = await page.locator("[data-position-id]").count();
  await page.locator("[data-position-id]").first().click();
  await capturePosition(page, first);
  for (let i = 1; i < total; i++) await capturePosition(page);
  return total;
}

export async function captureUnit(page: Page, fleetNumber: string): Promise<number> {
  const fleet = fleetNumber.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const notDone = page.getByRole("button", {
    name: new RegExp(`^(Position \\d+|Spare), ${fleet}, Not done`),
  });
  const sheet = page.getByRole("region", { name: /^Position \d|^Spare, / });
  await expect(page.locator("[data-position-id]").first()).toBeVisible();
  let captured = 0;
  for (;;) {
    if ((await sheet.count()) > 0) {
      await sheet.getByRole("button", { name: "Close", exact: true }).click();
      await expect(sheet).toHaveCount(0);
    }
    if ((await notDone.count()) === 0) return captured;
    await notDone.first().click();
    await capturePosition(page);
    captured++;
  }
}

export async function expectWhollyInViewport(page: Page, target: Locator, what: string) {
  await expect(target, what).toBeVisible();
  const box = await target.boundingBox();
  const view = page.viewportSize();
  if (box === null || view === null) throw new Error(`${what} has no box or no viewport`);
  expect(box.x, `${what} starts left of the screen`).toBeGreaterThanOrEqual(0);
  expect(box.y, `${what} starts above the screen`).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, `${what} runs past the right edge`).toBeLessThanOrEqual(view.width);
  expect(box.y + box.height, `${what} runs below the screen`).toBeLessThanOrEqual(view.height);
  return box;
}

export const done = (page: Page) =>
  page
    .locator("main")
    .getByRole("status")
    .filter({ has: page.getByRole("heading") });

export async function submit(page: Page) {
  await page.getByRole("button", { name: /review and submit/i }).click();
  await page.getByRole("button", { name: /submit inspection/i }).click();
}
