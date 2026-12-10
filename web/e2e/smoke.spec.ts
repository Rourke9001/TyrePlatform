import { expect, test } from "@playwright/test";

import { actAs } from "./admin";
import { MELUSI_DRIVER, NOMSA_CONTROLLER, TENANT_BAC } from "./bac";

test("a controller lands on the dashboard and reaches the units from it", async ({ page }) => {
  await actAs(page, NOMSA_CONTROLLER, TENANT_BAC);
  await page.goto("/");
  // FR-DSH-001, U49: the dashboard is the landing, rendered at "/". The URL
  // is read once the page has rendered, so a redirect would have moved it.
  await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();
  await expect(page).toHaveURL(/^https?:\/\/[^/]+\/$/);
  // The API sends asAt with six fractional digits (Go's time.Time); this
  // spec also runs on ios, which is WebKit, where a Date that refused them
  // would render the invalid-instant marker (rule 6).
  const asAt = page.getByText(/^As at /);
  await expect(asAt).toBeVisible();
  await expect(asAt).not.toContainText("invalid date");
  // Below 1024px the nav is a drawer whose closed links are hidden, so the
  // phone projects open Menu first; a desk has no Menu button.
  const menu = page.getByRole("button", { name: "Menu" });
  if (await menu.isVisible()) await menu.click();
  // The dashboard has its own "Units" panel and a "Stale units" tile, so
  // the click is proved by the URL and the exact h1, not a loose name.
  await page.getByRole("link", { name: "Units", exact: true }).click();
  await expect(page).toHaveURL(/\/fleet$/);
  await expect(page.getByRole("heading", { level: 1, name: "Units", exact: true })).toBeVisible();
  await expect(page.getByText("HORSE", { exact: true }).first()).toBeVisible();
});

test("a driver lands on their own work, never the fleet", async ({ page }) => {
  await actAs(page, MELUSI_DRIVER, TENANT_BAC);
  await page.goto("/");
  // FR-DSH-012 as amended: a driver's landing view is their trip's truck and
  // trailers, with what is due on each.
  await expect(page).toHaveURL(/\/my$/);
  await expect(
    page.getByRole("heading", { level: 1, name: /^(Morning|Afternoon|Evening)\b/ }),
  ).toBeVisible();
  // Asserts only what no run moves: bacTasks.setup.ts gives HORSE a standing
  // task, and capture.spec.ts opens and closes tasks on HORSE and LINK12 on
  // android while this runs elsewhere. LINK6 never has one, so it renders as
  // an answer, named and not linked, never as an error.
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
  // RequireCapability renders nothing rather than an explanation; assert
  // after /api/me resolves so the count-0 cannot pass on an unrendered page.
  await expect(page.getByRole("heading", { name: "Units" })).toHaveCount(0);
});

test("the server, not the screen, is the control", async ({ request }) => {
  // NFR-SEC-006 / FR-AUT-005a: absence of a view is presentation; the
  // refusal must come from the API whatever the client renders. Requests go
  // through the same vite proxy the app uses.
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
