import { expect, test } from "@playwright/test";

import { openMenu, openSettings, scrollTop } from "../menu";

test("the wheel reaches the last item of the menu, at 640 by 400", async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 400 });
  await openSettings(page, 300);
  const { items } = await openMenu(page);
  const last = items[items.length - 1];
  await expect(last).not.toBeInViewport();
  await page.mouse.move(100, 200);
  await page.mouse.wheel(0, 2000);
  await expect(last).toBeInViewport({ ratio: 1 });
});

for (const { fits, width, height } of [
  { fits: "is longer than the window", width: 640, height: 400 },
  { fits: "fits the window", width: 1000, height: 800 },
]) {
  test(`the page stays still behind a menu that ${fits}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openSettings(page, 300);
    const { button } = await openMenu(page);
    for (const x of [100, width - 20]) {
      await page.mouse.move(x, 200);
      for (let i = 0; i < 3; i++) await page.mouse.wheel(0, 1000);
    }
    await page.keyboard.press("End");
    await page.keyboard.press("Escape");
    await expect(button).toBeFocused();
    await page.mouse.wheel(0, 50);
    await expect.poll(() => scrollTop(page)).toBe(350);
  });
}
