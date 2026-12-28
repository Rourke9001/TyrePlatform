import { expect, test } from "@playwright/test";

import { openMenu, openSettings, scrollTop } from "../menu";

const SHORT_WINDOWS = [
  { name: "a laptop at 200% zoom", width: 640, height: 400 },
  { name: "a phone on its side", width: 844, height: 390 },
];

for (const { name, width, height } of SHORT_WINDOWS) {
  test.describe(`the menu on ${name}, ${width} by ${height}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height });
      await openSettings(page, 300);
    });

    test("Tab shows every item, and stays in the menu", async ({ page }) => {
      const { panel, items } = await openMenu(page);
      expect(await panel.evaluate((el) => el.scrollHeight)).toBeGreaterThan(height);
      for (const item of [...items, items[0]]) {
        await page.keyboard.press("Tab");
        await expect(item).toBeFocused();
        await expect(item).toBeInViewport({ ratio: 1 });
      }
      await page.keyboard.press("Shift+Tab");
      const last = items[items.length - 1];
      await expect(last).toBeFocused();
      await expect(last).toBeInViewport({ ratio: 1 });
      expect(await scrollTop(page)).toBe(300);
    });

    test("every item can be scrolled to and pressed", async ({ page }) => {
      const { button, items } = await openMenu(page);
      for (const item of items) await item.click({ trial: true });
      await page.getByRole("link", { name: "Add a user", exact: true }).click();
      await expect(page.getByRole("heading", { level: 1, name: "Add a user" })).toBeVisible();
      await expect(button).toHaveAttribute("aria-expanded", "false");
      expect(await scrollTop(page), "a new page starts at its top").toBe(0);
    });

    test("a double press on Menu opens it and chooses nothing", async ({ page }) => {
      const { button, items } = await openMenu(page);
      const box = await button.boundingBox();
      if (box === null) throw new Error("Menu has no box on screen");
      const [x, y] = [box.x + box.width / 2, box.y + box.height - 4];
      const under = await items[0].boundingBox();
      expect(under?.y, "the first item lies under the button").toBeLessThan(y);
      await page.mouse.move(x, y);
      await page.mouse.down({ clickCount: 2 });
      await page.mouse.up({ clickCount: 2 });
      await expect(button).toHaveAttribute("aria-expanded", "true");
      await expect(page.getByRole("heading", { level: 1, name: "Fleet settings" })).toBeVisible();
      await page.mouse.click(x, y);
      await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
    });

    test("Back closes it, and it stays closed on Forward", async ({ page }) => {
      const { button, panel } = await openMenu(page);
      await page.getByRole("link", { name: "Dashboard", exact: true }).click();
      await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
      await expect(panel).toBeHidden();
      await openMenu(page);
      await page.goBack();
      await expect(page.getByRole("heading", { level: 1, name: "Fleet settings" })).toBeVisible();
      await expect(panel).toBeHidden();
      await expect(button).toBeFocused();
      await expect.poll(() => scrollTop(page)).toBe(300);
      await page.goForward();
      await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
      await expect(button).toHaveAttribute("aria-expanded", "false");
    });

    test("it opens at its first item, and closing it gives the focus back and leaves the page alone", async ({
      page,
    }) => {
      const waysToClose = [
        () => page.keyboard.press("Escape"),
        () => page.mouse.click(width - 20, height / 2),
      ];
      for (const close of waysToClose) {
        const { button, panel, items } = await openMenu(page);
        await expect(items[0]).toBeInViewport({ ratio: 1 });
        await items[items.length - 1].click({ trial: true });
        await close();
        await expect(panel).toBeHidden();
        await expect(button).toHaveAttribute("aria-expanded", "false");
        await expect(button).toBeFocused();
        expect(await scrollTop(page)).toBe(300);
      }
    });
  });
}
