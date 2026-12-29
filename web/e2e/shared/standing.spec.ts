import { expect, test, type Locator, type Page } from "@playwright/test";

import { actAsSandboxUser } from "../admin";
import { startInspection } from "../captureSteps";
import { everyReadFails, noticeOf, NOT_TRIED_AGAIN } from "../failedReads";
import { openMenu, scrollTo } from "../menu";
import {
  apiGet,
  configFor,
  createUnit,
  nominateSandboxDriver,
  SANDBOX_CONTROLLER,
  SANDBOX_DRIVER,
  uniqueRunSuffix,
  type AxleConfiguration,
} from "../sandbox";
import { walkWhatStands } from "../standing";

async function leavesThePage(within: Locator, names: string[]): Promise<void> {
  const walk = await walkWhatStands(within);
  expect(walk.names).toEqual(expect.arrayContaining(names));
  expect(walk.moved).toEqual([]);
}

async function openTruck(page: Page): Promise<Locator> {
  await actAsSandboxUser(page, SANDBOX_CONTROLLER);
  const configs = (await apiGet(page, "/api/axle-configurations")) as AxleConfiguration[];
  const truck = `P531-${uniqueRunSuffix()}`;
  const unitId = await createUnit(page, truck, "HORSE", configFor(configs, "HORSE_6X4"));
  await page.goto(`/fleet/units/${unitId}`);
  const setStatus = page.getByRole("button", { name: "Set status" });
  await expect(setStatus).toBeVisible();
  return setStatus;
}

async function openTruckUnderTheNotice(page: Page): Promise<Locator> {
  const setStatus = await openTruck(page);
  await everyReadFails(page, { status: NOT_TRIED_AGAIN });
  await expect(noticeOf(page)).toBeInViewport();
  return setStatus;
}

for (const [width, height] of [
  [1440, 900],
  [1280, 720],
  [1280, 500],
  [640, 400],
  [390, 844],
  [390, 300],
  [320, 256],
] as const) {
  const wide = width >= 1024;
  const barStays = wide || height > 350;

  test.describe(`focus on what stands still leaves an office page where it is, ${width} by ${height}`, () => {
    test.beforeEach(({ page }) => page.setViewportSize({ width, height }));

    const inTheBar = barStays ? ["Skip to the page"] : [];
    const always = wide ? [...inTheBar, "Dashboard", "Add a unit"] : inTheBar;

    test("on the page", async ({ page }) => {
      await openTruck(page);
      await scrollTo(page, 300);
      await leavesThePage(page.locator("body"), always);
    });

    test("on the page under the notice", async ({ page }) => {
      await openTruckUnderTheNotice(page);
      await scrollTo(page, 300);
      await leavesThePage(page.locator("body"), [...always, "Check again"]);
    });

    if (!wide) {
      test("in the menu", async ({ page }) => {
        await openTruckUnderTheNotice(page);
        await scrollTo(page, barStays ? 300 : 0);
        const { panel } = await openMenu(page);
        await leavesThePage(panel, ["Dashboard", "Add a unit"]);
      });
    }

    test("in a question", async ({ page }) => {
      const setStatus = await openTruckUnderTheNotice(page);
      const form = page.locator("form").filter({ has: setStatus });
      await form.getByLabel("Status").selectOption("DISPOSED");
      await form.getByLabel("Reason").fill("Sold");
      await setStatus.click();
      await leavesThePage(page.getByRole("dialog"), ["Keep it", "Set to Disposed"]);
    });
  });
}

for (const [width, height] of [
  [640, 400],
  [390, 300],
  [320, 256],
] as const) {
  test(`focus on what stands still leaves a driver's page where it is, ${width} by ${height}`, async ({
    page,
  }) => {
    const configs = (await apiGet(page, "/api/axle-configurations")) as AxleConfiguration[];
    const truck = `P531-${uniqueRunSuffix()}`;
    const vehicleId = await createUnit(page, truck, "HORSE", configFor(configs, "HORSE_6X4"));
    const { id: taskId } = await nominateSandboxDriver(page, vehicleId);
    await actAsSandboxUser(page, SANDBOX_DRIVER);
    await page.setViewportSize({ width, height });
    await startInspection(page, { vehicleId, taskId });
    await page.locator("[data-position-id]").first().click();
    await leavesThePage(page.getByRole("region", { name: /^Position \d/ }), ["1"]);

    await page.goto("/my");
    await expect(page.getByRole("link", { name: `Continue ${truck}` })).toBeVisible();
    await scrollTo(page, 40);
    await leavesThePage(page.locator("body"), [`Continue ${truck}`]);
  });
}

test("focus in the photo viewer leaves the page where it is", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 300 });
  await page.goto("/dev/design");
  await page.getByRole("button", { name: "Open photo: LINK-A position 3" }).first().click();
  const viewer = page.getByRole("dialog", { name: "LINK-A position 3" });
  await leavesThePage(viewer, ["Next photo", "Close"]);
});
