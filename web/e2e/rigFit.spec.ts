import { expect, test } from "@playwright/test";

import { startInspection } from "./captureSteps";
import { actAsDriver, assignedVehicle, standingTask } from "./driver";

test.skip(({ isMobile }) => !isMobile, "the rig is judged at phone width");

test.beforeEach(async ({ page }) => {
  await actAsDriver(page);
});

const PHONE = { width: 360, height: 780 };

const GLOVE_PX = 56;

test("every tile of the whole HORSE rig is glove-sized on a 360px phone", async ({
  page,
  request,
}) => {
  await page.setViewportSize(PHONE);
  const horse = await assignedVehicle(request, "HORSE");
  const task = await standingTask(request);
  await startInspection(page, { vehicleId: horse.id, taskId: task.id, rig: "whole" });
  const tiles = page.locator("[data-position-id]");
  await expect(tiles.first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);

  expect(await page.evaluate(() => window.innerWidth)).toBe(PHONE.width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    PHONE.width,
  );

  const all = await tiles.all();
  expect(all.length).toBeGreaterThan(0);
  for (const tile of all) {
    const name = (await tile.getAttribute("aria-label")) ?? "a tile";
    await tile.scrollIntoViewIfNeeded();
    const box = await tile.boundingBox();
    if (box === null) throw new Error(`${name} has no box on screen`);
    expect(box.width, `${name} width`).toBeGreaterThanOrEqual(GLOVE_PX);
    expect(box.height, `${name} height`).toBeGreaterThanOrEqual(GLOVE_PX);
    expect(box.x, `${name} starts off the phone`).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, `${name} runs off the phone`).toBeLessThanOrEqual(PHONE.width);
  }
});
