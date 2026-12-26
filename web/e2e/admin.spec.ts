import { expect, test } from "@playwright/test";

import { actAsOrgAdmin, actAsUser } from "./admin";
import { apiPost } from "./sandbox";

test.describe.configure({ mode: "serial" });

const RUN = Date.now().toString().slice(-6);
const FLEET = `E2E-${RUN}`;
const EMAIL = `e2e-driver-${RUN}@example.invalid`;

test.beforeEach(async ({ page }) => {
  await actAsOrgAdmin(page);
});

test("an org admin can build a tenant from nothing", async ({ page, browser }) => {
  await page.goto("/admin/units/new");
  const [unitRes] = await Promise.all([
    page.waitForResponse(
      (res) => new URL(res.url()).pathname === "/api/vehicles" && res.request().method() === "POST",
    ),
    (async () => {
      await page.getByLabel(/fleet number/i).fill(FLEET);
      await page.getByLabel(/unit kind/i).selectOption("HORSE");
      await page.getByRole("button", { name: /add unit/i }).click();
    })(),
  ]);
  await expect(page.getByRole("status")).toContainText(FLEET);
  const vehicleId = ((await unitRes.json()) as { id: string }).id;

  await page.goto("/admin/users/new");
  const [userRes] = await Promise.all([
    page.waitForResponse(
      (res) => new URL(res.url()).pathname === "/api/users" && res.request().method() === "POST",
    ),
    (async () => {
      await page.getByLabel(/email/i).fill(EMAIL);
      await page.getByLabel(/name/i).fill(`E2E Driver ${RUN}`);
      await page.getByRole("button", { name: /add user/i }).click();
    })(),
  ]);
  await expect(page.getByRole("status")).toContainText("E2E Driver");
  const userId = ((await userRes.json()) as { id: string }).id;

  await expect(page.getByRole("heading", { name: "Assign to a unit" })).toHaveCount(0);

  await apiPost(page, "/api/trips", {
    motiveVehicleId: vehicleId,
    driverUserId: userId,
    addTrailers: [],
  });
  const task = (await apiPost(page, `/api/vehicles/${vehicleId}/inspection-tasks`, {})) as {
    id: string;
  };

  const driverContext = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const driverPage = await driverContext.newPage();
  await actAsUser(driverPage, userId);
  await driverPage.goto(`/capture/${vehicleId}?taskId=${task.id}`);
  await expect(driverPage.getByRole("heading", { name: FLEET })).toBeVisible();
  await driverContext.close();
});
