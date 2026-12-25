import { expect, type Locator, type Page } from "@playwright/test";

export const TREADS = [
  ["1", "3"],
  ["1", "3"],
  ["1", "4"],
];
export const PRESSURE = ["8", "0", "0"];

export type Rig = "solo" | "whole" | { keep: string };

export async function startInspection(
  page: Page,
  at: { vehicleId: string; taskId: string; rig?: Rig },
) {
  await page.goto(`/capture/${at.vehicleId}?taskId=${at.taskId}`);
  await startHere(page, at.rig);
}

export async function startHere(page: Page, rig: Rig = "solo") {
  const start = page.getByRole("button", { name: /start inspection/i });
  // Playwright's all() does not wait. Called before the page loads, it finds no
  // checkboxes and the whole rig starts.
  await expect(start).toBeVisible();
  if (rig !== "whole") {
    const keep = rig === "solo" ? null : rig.keep;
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

export async function advanceTo(page: Page, next: Locator) {
  try {
    await expect(next).toHaveAttribute("aria-current", "true", { timeout: 500 });
  } catch {
    await page.getByRole("button", { name: /next ›/i }).click();
    await expect(next).toHaveAttribute("aria-current", "true");
  }
}

export async function enterField(page: Page, digits: string[], next: Locator) {
  for (const d of digits) {
    await page.getByRole("button", { name: d, exact: true }).click();
  }
  await advanceTo(page, next);
}

export const openSheet = (page: Page, named: string) => page.getByRole("region", { name: named });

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

export async function onScreen(page: Page, target: Locator, what: string) {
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
