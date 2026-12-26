import { expect, test, type Locator } from "@playwright/test";

import { GLOVE_PX } from "../captureSteps";
import { actAsDriver, assignedVehicle, standingTask } from "../driver";

test.beforeEach(async ({ page }) => {
  await actAsDriver(page);
});

const FLOOR_PX = 44;
async function expectAtLeast(target: Locator, px: number, what: string) {
  const box = await target.boundingBox();
  if (box === null) throw new Error(`${what} has no box on screen`);
  expect(box.height, `${what} height`).toBeGreaterThanOrEqual(px);
  expect(box.width, `${what} width`).toBeGreaterThanOrEqual(px);
}

test("every capture target is thumb-sized", async ({ page, request }) => {
  const horse = await assignedVehicle(request, "HORSE");
  const task = await standingTask(request);
  await page.goto(`/capture/${horse.id}?taskId=${task.id}`);
  const start = page.getByRole("button", { name: /start inspection/i });
  await expect(start).toBeVisible();

  const boxes = await page.getByRole("group", { name: "Your rig" }).getByRole("checkbox").all();
  expect(boxes.length, "the HORSE heads a rig with boxes to tick").toBeGreaterThan(0);
  for (const box of boxes) {
    const card = box.locator("..");
    await expectAtLeast(card, GLOVE_PX, `rig box "${(await card.innerText()).trim()}"`);
  }

  await start.click();
  await page.locator("[data-position-id]").first().click();

  const keys = [
    page.getByRole("button", { name: "1", exact: true }),
    page.getByRole("button", { name: "5", exact: true }),
    page.getByRole("button", { name: "0", exact: true }),
    page.getByRole("button", { name: /next ›|done ›|seen it ›/i }),
  ];
  for (const key of keys) {
    await expectAtLeast(key, FLOOR_PX, `key "${await key.innerText()}"`);
  }

  const close = page
    .getByRole("region", { name: /^Position \d+$/ })
    .getByRole("button", { name: "Close", exact: true });
  await expectAtLeast(close, GLOVE_PX, "the position sheet's Close");
});
