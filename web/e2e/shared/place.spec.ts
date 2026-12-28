import { expect, test, type Page } from "@playwright/test";

import { openMenu, openSettings, scrollTop } from "../menu";

const WIDTHS = [
  { width: 390, narrow: true },
  { width: 1280, narrow: false },
];

for (const { width, narrow } of WIDTHS) {
  test.describe(`at ${width} wide`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: 600 });
    });

    async function choose(page: Page, name: string): Promise<void> {
      if (narrow) await openMenu(page);
      const nav = page.getByRole("navigation", { name: "Main" });
      await nav.getByRole("link", { name, exact: true }).click();
      await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    }

    async function scrollTo(page: Page, y: number): Promise<void> {
      await expect
        .poll(() =>
          page.evaluate((top) => {
            window.scrollTo(0, top);
            return window.scrollY;
          }, y),
        )
        .toBe(y);
    }

    test("a page opens at its top, and Back and Forward return to the place", async ({ page }) => {
      await openSettings(page, 300);
      await choose(page, "Dashboard");
      expect(await scrollTop(page)).toBe(0);
      await scrollTo(page, 200);
      await choose(page, "Fleet settings");
      expect(await scrollTop(page), "a page that is already loaded").toBe(0);

      await page.goBack();
      await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
      await expect.poll(() => scrollTop(page)).toBe(200);
      await page.goBack();
      await expect(page.getByRole("heading", { level: 1, name: "Fleet settings" })).toBeVisible();
      await expect.poll(() => scrollTop(page)).toBe(300);
      await page.goForward();
      await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
      await expect.poll(() => scrollTop(page)).toBe(200);
    });
  });
}
