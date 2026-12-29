import type { Locator, Page } from "@playwright/test";

import { SANDBOX_PATTERN, SANDBOX_SIZE } from "./sandbox";

export const isDrawn = (field: Locator) =>
  field.evaluate((el) => {
    const { left, right, top, bottom } = el.getBoundingClientRect();
    return [top + 4, bottom - 4].every((y) => {
      const drawn = document.elementFromPoint((left + right) / 2, y);
      return drawn !== null && el.contains(drawn);
    });
  });

export async function purchaseDateAtTheFoot(page: Page): Promise<Locator> {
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
