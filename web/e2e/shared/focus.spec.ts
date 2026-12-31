import { expect, test, type Page } from "@playwright/test";

import { actAsSandboxUser } from "../admin";
import { isDrawn, purchaseDateAtTheFoot } from "../fieldAtTheFoot";
import { SANDBOX_CONTROLLER } from "../sandbox";

test.beforeEach(async ({ page }) => {
  await actAsSandboxUser(page, SANDBOX_CONTROLLER);
});

async function priceFailsLate(page: Page): Promise<() => Promise<void>> {
  let answer = (): void => undefined;
  const heldBack = new Promise<void>((resolve) => (answer = resolve));
  await page.route("**/api/tyre-price-estimate**", async (route) => {
    await heldBack;
    return route.fulfill({ status: 500, json: {} });
  });
  return async () => {
    answer();
    await expect(page.getByText("We could not check the list price.")).toBeAttached({
      timeout: 15_000,
    });
  };
}

for (const [width, height] of [
  [390, 844],
  [320, 256],
] as const) {
  test(`the field that has the focus stays in the window when only a sentence above it is new, ${width} by ${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    const fails = await priceFailsLate(page);
    const field = await purchaseDateAtTheFoot(page);
    await expect.poll(() => isDrawn(field)).toBe(true);
    await fails();
    await expect.poll(() => isDrawn(field)).toBe(true);
  });
}

test("a new sentence does not bring back a field that the person has scrolled away from", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 500 });
  const fails = await priceFailsLate(page);
  const field = await purchaseDateAtTheFoot(page);
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(field).not.toBeInViewport();
  await fails();
  await expect(field).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});
