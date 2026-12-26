import { expect, test, type Locator } from "@playwright/test";

import { GLOVE_PX } from "../captureSteps";
import { actAsDriver, assignedVehicle, standingTask } from "../driver";

test.beforeEach(async ({ page }) => {
  await actAsDriver(page);
});

const PHONES = [
  { name: "an iPhone 14", width: 390, height: 844 },
  { name: "the smallest supported phone", width: 360, height: 780 },
];

async function boxOf(target: Locator, what: string) {
  const box = await target.boundingBox();
  if (box === null) throw new Error(`${what} has no box on screen`);
  return box;
}

for (const phone of PHONES) {
  test(`the entry tiles and the go key fit ${phone.name}, ${phone.width}x${phone.height}`, async ({
    page,
    request,
  }) => {
    await page.setViewportSize(phone);
    const horse = await assignedVehicle(request, "HORSE");
    const task = await standingTask(request);
    await page.goto(`/capture/${horse.id}?taskId=${task.id}`);
    await page.getByRole("button", { name: /start inspection/i }).click();
    await page.locator("[data-position-id]").first().click();
    await expect(page.getByText("Enter left to right, as seen from above.")).toBeVisible();
    await page.evaluate(() => document.fonts.ready);

    // Under mobile emulation a page wider than the phone widens innerWidth too, and
    // the checks after this one would then pass.
    expect(await page.evaluate(() => window.innerWidth)).toBe(phone.width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      phone.width,
    );
    const sheet = page.getByRole("region", { name: /^Position \d+$/ });
    const scrollsSideways = await sheet.evaluate((el) => {
      const found: string[] = [];
      for (let node: Element | null = el; node; node = node.parentElement) {
        if (node.scrollWidth > node.clientWidth) found.push(node.tagName);
      }
      return found;
    });
    expect(scrollsSideways).toEqual([]);

    const tiles = [
      ...(await page.getByRole("button", { name: /^Tread reading \d+ of \d+$/ }).all()),
      page.getByRole("button", { name: "Pressure", exact: true }),
    ];
    expect(tiles).toHaveLength(4);
    let previousRight = 0;
    for (const tile of tiles) {
      const name = (await tile.getAttribute("aria-label")) ?? "a tile";
      const box = await boxOf(tile, name);
      expect(box.x, `${name} starts left of the tile before it`).toBeGreaterThanOrEqual(
        previousRight,
      );
      expect(box.x + box.width, `${name} runs off the phone`).toBeLessThanOrEqual(phone.width);
      expect(box.width, `${name} width`).toBeGreaterThanOrEqual(GLOVE_PX);
      expect(box.height, `${name} height`).toBeGreaterThanOrEqual(GLOVE_PX);
      expect(
        await tile.evaluate((el) => el.scrollWidth <= el.clientWidth),
        `${name} content overflows the tile`,
      ).toBe(true);
      previousRight = box.x + box.width;
    }

    const go = await boxOf(
      page.getByRole("button", { name: /next ›|done ›|seen it ›/i }),
      "go key",
    );
    expect(go.x).toBeGreaterThanOrEqual(0);
    expect(go.y).toBeGreaterThanOrEqual(0);
    expect(go.x + go.width).toBeLessThanOrEqual(phone.width);
    expect(go.y + go.height).toBeLessThanOrEqual(phone.height);

    // scrollWidth is rounded and misses a spill under a pixel, so the boxes are
    // compared.
    const pressure = page.getByRole("button", { name: "Pressure", exact: true });
    await pressure.click();
    for (const d of "1200") await page.getByRole("button", { name: d, exact: true }).click();
    await expect(pressure).toContainText("1,200");
    const spill = await pressure.getByText("1,200", { exact: true }).evaluate((val) => {
      const tile = val.closest("button");
      if (tile === null) return "no tile";
      const t = tile.getBoundingClientRect();
      const v = val.getBoundingClientRect();
      const border = parseFloat(getComputedStyle(tile).borderLeftWidth);
      return v.left >= t.left + border && v.right <= t.right - border ? null : "spills";
    });
    expect(spill, "1,200 inside the pressure tile").toBeNull();
  });
}

test("Tab and Shift+Tab never reach a control the open sheet hides", async ({ page, request }) => {
  await page.setViewportSize(PHONES[0]);
  const horse = await assignedVehicle(request, "HORSE");
  const task = await standingTask(request);
  await page.goto(`/capture/${horse.id}?taskId=${task.id}`);
  await page.getByRole("button", { name: /start inspection/i }).click();
  await page.locator("[data-position-id]").first().click();
  const layer = page.locator(".cap-sheet-layer");
  await expect(layer).toBeVisible();

  const hidden = () =>
    page.evaluate(() => {
      const at = document.activeElement;
      const inLayer = document.querySelector(".cap-sheet-layer")?.contains(at) ?? false;
      return at === null || at === document.body || inLayer
        ? null
        : `${at.tagName} "${at.getAttribute("aria-label") ?? at.textContent ?? ""}"`;
    });
  await layer.getByRole("button").first().focus();
  await page.keyboard.press("Shift+Tab");
  expect(await hidden(), "Shift+Tab from the sheet's first control").toBeNull();
  await layer.getByRole("button").first().focus();
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Tab");
    expect(await hidden(), `Tab ${i + 1} from the sheet's first control`).toBeNull();
  }
});
