import { expect, test, type Page } from "@playwright/test";

import { actAsPieter } from "../bac";
import { openMenu, openSettings, scrollTo, scrollTop } from "../menu";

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

    test("the page that is open, chosen from the menu, opens at its top, and Back returns to its filter and place", async ({
      page,
    }) => {
      await actAsPieter(page);
      await page.goto("/exceptions?severity=CRITICAL");
      const severity = page.getByRole("combobox", { name: "Severity" });
      const rules = page.locator("main").getByRole("link", { name: /FR-EXC-/ });
      await expect(rules.first()).toBeVisible();
      await scrollTo(page, 150);
      await choose(page, "Exceptions");
      await expect(page).toHaveURL(/\/exceptions$/);
      await expect(severity).toHaveValue("");
      await expect(rules.first()).toBeVisible();
      expect(await scrollTop(page), "chosen from its filtered list").toBe(0);

      await page.goBack();
      await expect(severity).toHaveValue("CRITICAL");
      await expect.poll(() => scrollTop(page)).toBe(150);
      await page.goForward();
      await expect(severity).toHaveValue("");

      await scrollTo(page, 200);
      await choose(page, "Exceptions");
      await expect.poll(() => scrollTop(page), "the same address chosen again").toBe(0);
    });

    test("focus on a control in the bar leaves the page where it is", async ({ page }) => {
      await openSettings(page, 300);
      const control = narrow
        ? page.getByRole("button", { name: "Menu", exact: true })
        : page.getByRole("link", { name: "Skip to the page" });
      await control.focus();
      await expect(control).toBeFocused();
      expect(await scrollTop(page)).toBe(300);
    });
  });
}

test("focus on an item that a short sidebar cuts off leaves the page where it is", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 500 });
  await openSettings(page, 300);
  const item = page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Units" });
  await item.evaluate((link) => {
    const sidebar = link.closest("nav")?.parentElement;
    if (sidebar) sidebar.scrollTop += link.getBoundingClientRect().bottom - 80;
  });
  await item.focus();
  await expect(item).toBeInViewport({ ratio: 1 });
  expect(await scrollTop(page)).toBe(300);
});
