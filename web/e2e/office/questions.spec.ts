import { expect, test, type Locator, type Page } from "@playwright/test";

import { actAsSandboxUser } from "../admin";
import { SANDBOX_CONTROLLER } from "../sandbox";

const WIDTHS = [390, 1280];
const QUESTIONS = [
  { opens: "End trip", keep: "Keep it going", action: "End trip" },
  { opens: "Log a rejected casing", keep: "Keep it at the retreader", action: "Reject and scrap" },
  { opens: "End rig, refused", keep: "Keep it coupled", action: "End rig" },
];

async function open(page: Page, opens: string): Promise<Locator> {
  await page.getByRole("button", { name: opens, exact: true }).first().click();
  const question = page.getByRole("dialog").and(page.locator("[aria-modal=true]"));
  await question.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  return question;
}

async function placeOf(target: Locator) {
  const box = await target.boundingBox();
  if (box === null) throw new Error("it has no box on screen");
  return box;
}

test.beforeEach(async ({ page }) => {
  await actAsSandboxUser(page, SANDBOX_CONTROLLER);
});

for (const width of WIDTHS) {
  test(`nothing moves under the finger while a question saves, ${width} wide`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/dev/design");
    for (const { opens, keep, action } of QUESTIONS) {
      const question = await open(page, opens);
      const act = question.getByRole("button", { name: action, exact: true });
      const stay = question.getByRole("button", { name: keep, exact: true });
      const places = async () => [await placeOf(question), await placeOf(act), await placeOf(stay)];

      const asked = await places();
      await act.click();
      await expect(act).toHaveAttribute("aria-busy", "true");
      expect(await places(), `${opens}, the first press`).toEqual(asked);

      if (opens === "End rig, refused") {
        await expect(question.getByRole("alert")).toBeVisible();
        const refused = await places();
        await act.click();
        await expect(act).toHaveAttribute("aria-busy", "true");
        expect(await places(), `${opens}, the press after a refusal`).toEqual(refused);
        await expect(question.getByRole("alert")).toBeVisible();
        await page.keyboard.press("Escape");
      }
      await expect(question).toHaveCount(0);
    }
  });

  test(`Tab goes through a question as the eye does, ${width} wide`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/dev/design");
    for (const { opens, keep, action } of QUESTIONS) {
      const question = await open(page, opens);
      const act = question.getByRole("button", { name: action, exact: true });
      const stay = question.getByRole("button", { name: keep, exact: true });
      await page.keyboard.press("Tab");
      await expect(stay).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(act).toBeFocused();
      const first = await placeOf(stay);
      const second = await placeOf(act);
      const beside = first.y === second.y && first.x < second.x;
      expect(beside || first.y < second.y, `${keep} stands before ${action}`).toBe(true);
      await page.keyboard.press("Escape");
      await expect(question).toHaveCount(0);
    }
  });
}
