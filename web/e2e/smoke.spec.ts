import { expect, test } from "@playwright/test";

import { actAs } from "./admin";
import { MELUSI_DRIVER, NOMSA_CONTROLLER, TENANT_BAC } from "./bac";

test("a controller lands on the dashboard and reaches the units from it", async ({ page }) => {
  await actAs(page, NOMSA_CONTROLLER, TENANT_BAC);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/$/);
  const asAt = page.getByText(/^As at /);
  await expect(asAt).toBeVisible();
  await expect(asAt).not.toContainText("invalid date");
  const menu = page.getByRole("button", { name: "Menu" });
  if (await menu.isVisible()) await menu.click();
  await page.getByRole("link", { name: "Units", exact: true }).click();
  await expect(page).toHaveURL(/\/fleet$/);
  await expect(page.getByRole("heading", { level: 1, name: "Units", exact: true })).toBeVisible();
  await expect(page.getByText("HORSE", { exact: true }).first()).toBeVisible();
});

test("a driver lands on their own work, never the fleet", async ({ page }) => {
  await actAs(page, MELUSI_DRIVER, TENANT_BAC);
  await page.goto("/");
  await expect(page).toHaveURL(/\/my$/);
  await expect(
    page.getByRole("heading", { level: 1, name: /^(Morning|Afternoon|Evening)\b/ }),
  ).toBeVisible();
  const trip = page.getByRole("region", { name: "Your trip" });
  for (const unit of ["HORSE", "LINK6", "LINK12"]) {
    await expect(trip).toContainText(unit);
  }
  await expect(trip.getByRole("listitem").filter({ hasText: /^LINK6$/ })).toBeVisible();
  await expect(trip.getByRole("link", { name: /^LINK6/ })).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("the capability guard hides the fleet from a driver", async ({ page }) => {
  await actAs(page, MELUSI_DRIVER, TENANT_BAC);
  const settled = page.waitForResponse("**/api/me");
  await page.goto("/fleet");
  await settled;
  await expect(page.getByRole("heading", { name: "Units" })).toHaveCount(0);
});

test("the server, not the screen, is the control", async ({ request }) => {
  const asDriver = await request.get("/api/vehicles", {
    headers: { "X-Tenant-ID": TENANT_BAC, "X-User-ID": MELUSI_DRIVER },
  });
  expect(asDriver.status()).toBe(403);

  const asController = await request.get("/api/vehicles", {
    headers: { "X-Tenant-ID": TENANT_BAC, "X-User-ID": NOMSA_CONTROLLER },
  });
  expect(asController.status()).toBe(200);
  const vehicles = (await asController.json()) as { fleetNumber: string }[];
  expect(vehicles.length).toBeGreaterThan(0);
  expect(vehicles.map((v) => v.fleetNumber)).toContain("HORSE");
});
