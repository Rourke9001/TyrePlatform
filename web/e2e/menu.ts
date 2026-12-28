import { expect, type Locator, type Page } from "@playwright/test";

import { actAsSandboxOrgAdmin } from "./admin";

export interface Menu {
  button: Locator;
  panel: Locator;
  items: Locator[];
}

export const scrollTop = (page: Page) => page.evaluate(() => window.scrollY);

export async function scrollTo(page: Page, y: number): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate((top) => {
        window.scrollTo(0, top);
        return window.scrollY;
      }, y),
    )
    .toBe(y);
}

// In WebKit, Playwright's own click scrolls a button in the bar into view first, which moves the page.
export async function pressAt(page: Page, target: Locator): Promise<void> {
  const box = await target.boundingBox();
  if (box === null) throw new Error("it has no box on screen");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

export async function openMenu(page: Page): Promise<Menu> {
  const button = page.getByRole("button", { name: "Menu", exact: true });
  await pressAt(page, button);
  await expect(button).toHaveAttribute("aria-expanded", "true");
  const nav = page.getByRole("navigation", { name: "Main" });
  const panel = nav.locator("..");
  await panel.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  return { button, panel, items: await nav.getByRole("link").all() };
}

export async function openSettings(page: Page, scrolledTo: number): Promise<void> {
  await actAsSandboxOrgAdmin(page);
  await page.goto("/settings");
  await expect(page.getByRole("heading", { name: "Tread thresholds" })).toBeVisible();
  await scrollTo(page, scrolledTo);
}
