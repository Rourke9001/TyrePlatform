import { expect, test } from "@playwright/test";

import { actAsDriver } from "../driver";
import { throughAServer } from "../serverThatHangs";

test("Try again asks the server at once, also while the app's own next try hangs", async ({
  page,
  baseURL,
}) => {
  await actAsDriver(page);
  let hangs = true;
  let asked = 0;
  const tasksHang = (path: string) => {
    if (path !== "/api/my/tasks") return false;
    asked++;
    return hangs;
  };
  await throughAServer(baseURL ?? "", tasksHang, async (origin) => {
    await page.goto(`${origin}/my`);
    const tryAgain = page.getByRole("button", { name: "Try again" });
    await expect(tryAgain).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => asked, "the app tries again by itself").toBe(2);
    hangs = false;
    await tryAgain.click();
    await expect(tryAgain).toHaveCount(0, { timeout: 3_000 });
    expect(asked).toBe(3);
  });
});
