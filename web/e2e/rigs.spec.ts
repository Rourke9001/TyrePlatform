import { expect, test } from "@playwright/test";

import { actAsUser } from "./admin";
import {
  apiGet,
  configFor,
  createUnit,
  nominateSandboxDriver,
  posted,
  ACTOR,
  CONTROLLER,
  SANDBOX_DRIVER,
  type AxleConfiguration,
} from "./sandbox";

test.describe.configure({ mode: "serial" });

test.skip(
  ({ browserName, isMobile }) => browserName !== "chromium" || isMobile,
  "a writing spec runs on one project; this is the fleet screen, judged at desktop size",
);

const RUN = Date.now().toString().slice(-6);
const HORSE_FLEET = `R6H-${RUN}`;
const TRAILER_FLEET = `R6T-${RUN}`;
const OTHER_FLEET = `R6X-${RUN}`;
const DESCRIPTOR = "front";

test.beforeEach(async ({ page }) => {
  await actAsUser(page, CONTROLLER);
});

test("a controller sets a rig on Sandbox and the driver is offered it", async ({
  page,
  browser,
}) => {
  const configs = (await apiGet(page, "/api/axle-configurations")) as AxleConfiguration[];
  const horseConfig = configFor(configs, "HORSE_6X4");
  const trailerConfig = configFor(configs, "TRAILER_2AXLE");

  const horseId = await createUnit(page, HORSE_FLEET, "HORSE", horseConfig);
  const trailerId = await createUnit(page, TRAILER_FLEET, "TRAILER", trailerConfig);
  const otherHorseId = await createUnit(page, OTHER_FLEET, "HORSE", horseConfig);

  const task = await nominateSandboxDriver(page, horseId);

  const untilHeader = page.getByRole("columnheader", { name: "Until", exact: true });
  const openTable = page.getByRole("table").filter({ hasNot: untilHeader });
  const endedTable = page.getByRole("table").filter({ has: untilHeader });

  await page.goto("/fleet/rigs");
  await page.getByLabel("Motive unit", { exact: true }).selectOption({ label: HORSE_FLEET });
  await page.getByLabel("Trailer", { exact: true }).selectOption({ label: TRAILER_FLEET });
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await page.getByLabel(`Descriptor for ${TRAILER_FLEET}`).fill(DESCRIPTOR);
  await expect(page.getByLabel("Effective from", { exact: true })).toHaveValue("");
  await Promise.all([
    posted(page, /^\/api\/combinations$/),
    page.getByRole("button", { name: "Set rig", exact: true }).click(),
  ]);

  await expect(
    page.getByRole("status").filter({ hasText: `Rig set for ${HORSE_FLEET}.` }),
  ).toBeVisible();
  const openRow = openTable.getByRole("row").filter({ hasText: HORSE_FLEET });
  await expect(openRow.getByRole("cell").first()).toHaveText(
    `${HORSE_FLEET} › ${TRAILER_FLEET} (${DESCRIPTOR})`,
  );

  await page.getByLabel("Motive unit", { exact: true }).selectOption({ label: OTHER_FLEET });
  await expect(
    page.getByLabel("Trailer", { exact: true }).getByRole("option", { name: TRAILER_FLEET }),
  ).toHaveCount(0);

  const refused = await page.request.post("/api/combinations", {
    headers: ACTOR,
    data: { motiveVehicleId: otherHorseId, towed: [{ vehicleId: trailerId }] },
  });
  expect(refused.status()).toBe(422);
  const refusal = (await refused.json()) as { code: string; message: string };
  expect(refusal.code).toBe("TY017");
  expect(refusal.message).toBe(
    `${TRAILER_FLEET} is in the rig headed by ${HORSE_FLEET}; end that rig first`,
  );

  const driverContext = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const driverPage = await driverContext.newPage();
  await actAsUser(driverPage, SANDBOX_DRIVER);
  await driverPage.goto(`/capture/${horseId}?taskId=${task.id}`);
  await expect(driverPage.getByRole("heading", { name: HORSE_FLEET })).toBeVisible();
  const yourRig = driverPage.getByRole("group", { name: "Your rig" });
  await expect(yourRig).toBeVisible();
  await expect(yourRig.getByRole("checkbox", { name: TRAILER_FLEET })).toBeChecked();
  await driverContext.close();

  await Promise.all([
    posted(page, /^\/api\/combinations\/[^/]+\/end$/),
    openRow.getByRole("button", { name: "End rig", exact: true }).click(),
  ]);
  await expect(
    page.getByRole("status").filter({ hasText: `Rig ended for ${HORSE_FLEET}.` }),
  ).toBeVisible();
  const endedRow = endedTable.getByRole("row").filter({ hasText: HORSE_FLEET });
  await expect(endedRow.getByRole("cell").first()).toHaveText(
    `${HORSE_FLEET} › ${TRAILER_FLEET} (${DESCRIPTOR})`,
  );
  await expect(endedRow.getByRole("cell").nth(2)).toHaveText(/\d{4}/);
  await expect(openTable.getByRole("row").filter({ hasText: HORSE_FLEET })).toHaveCount(0);

  const afterContext = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const afterPage = await afterContext.newPage();
  await actAsUser(afterPage, SANDBOX_DRIVER);
  await afterPage.goto(`/capture/${horseId}?taskId=${task.id}`);
  await expect(afterPage.getByRole("heading", { name: HORSE_FLEET })).toBeVisible();
  await expect(afterPage.getByRole("group", { name: "Your rig" })).toHaveCount(0);
  await afterContext.close();
});
