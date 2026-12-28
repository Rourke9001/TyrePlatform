import { expect, test } from "@playwright/test";

import { actAsSandboxUser, openPageAsSandboxUser } from "../admin";
import {
  apiGet,
  cellUnder,
  configFor,
  createUnit,
  nominateSandboxDriver,
  postSucceeded,
  SANDBOX_CONTROLLER_HEADERS,
  SANDBOX_CONTROLLER,
  SANDBOX_DRIVER,
  type AxleConfiguration,
  uniqueRunSuffix,
} from "../sandbox";

const RUN = uniqueRunSuffix();
const HORSE_FLEET = `R6H-${RUN}`;
const TRAILER_FLEET = `R6T-${RUN}`;
const OTHER_FLEET = `R6X-${RUN}`;
const DESCRIPTOR = "front";

test.beforeEach(async ({ page }) => {
  await actAsSandboxUser(page, SANDBOX_CONTROLLER);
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
  await expect(
    page.getByLabel("Effective from", { exact: true }),
    "a blank date leaves the server to take the tenant's day",
  ).toHaveValue("");
  await Promise.all([
    postSucceeded(page, /^\/api\/combinations$/),
    page.getByRole("button", { name: "Set rig", exact: true }).click(),
  ]);

  await expect(
    page.getByRole("status").filter({ hasText: `Rig set for ${HORSE_FLEET}.` }),
  ).toBeVisible();
  const openRow = openTable.getByRole("row").filter({ hasText: HORSE_FLEET });
  await expect(await cellUnder(openTable, openRow, "Rig")).toHaveText(
    `${HORSE_FLEET} › ${TRAILER_FLEET} (${DESCRIPTOR})`,
  );

  await page.getByLabel("Motive unit", { exact: true }).selectOption({ label: OTHER_FLEET });
  await expect(
    page.getByLabel("Trailer", { exact: true }).getByRole("option", { name: TRAILER_FLEET }),
  ).toHaveCount(0);

  const refused = await page.request.post("/api/combinations", {
    headers: SANDBOX_CONTROLLER_HEADERS,
    data: { motiveVehicleId: otherHorseId, towed: [{ vehicleId: trailerId }] },
  });
  expect(refused.status()).toBe(422);
  const refusal = (await refused.json()) as { code: string; message: string };
  expect(refusal.code).toBe("TY017");
  expect(refusal.message).toBe(
    `${TRAILER_FLEET} is in the rig headed by ${HORSE_FLEET}; end that rig first`,
  );

  const driverPage = await openPageAsSandboxUser(browser, SANDBOX_DRIVER);
  await driverPage.goto(`/capture/${horseId}?taskId=${task.id}`);
  await expect(driverPage.getByRole("heading", { name: HORSE_FLEET })).toBeVisible();
  const yourRig = driverPage.getByRole("group", { name: "Your rig" });
  await expect(yourRig).toBeVisible();
  await expect(yourRig.getByRole("checkbox", { name: TRAILER_FLEET })).toBeChecked();
  await driverPage.close();

  await openRow.getByRole("button", { name: "End rig", exact: true }).click();
  const question = page.getByRole("dialog", { name: `End the rig of ${HORSE_FLEET}?` });
  await Promise.all([
    postSucceeded(page, /^\/api\/combinations\/[^/]+\/end$/),
    question.getByRole("button", { name: "End rig", exact: true }).click(),
  ]);
  await expect(
    page.getByRole("status").filter({ hasText: `Rig ended for ${HORSE_FLEET}.` }),
  ).toBeVisible();
  const endedRow = endedTable.getByRole("row").filter({ hasText: HORSE_FLEET });
  await expect(await cellUnder(endedTable, endedRow, "Rig")).toHaveText(
    `${HORSE_FLEET} › ${TRAILER_FLEET} (${DESCRIPTOR})`,
  );
  await expect(await cellUnder(endedTable, endedRow, "Until")).toHaveText(/\d{4}/);
  await expect(openTable.getByRole("row").filter({ hasText: HORSE_FLEET })).toHaveCount(0);

  const afterPage = await openPageAsSandboxUser(browser, SANDBOX_DRIVER);
  await afterPage.goto(`/capture/${horseId}?taskId=${task.id}`);
  await expect(afterPage.getByRole("heading", { name: HORSE_FLEET })).toBeVisible();
  await expect(afterPage.getByRole("group", { name: "Your rig" })).toHaveCount(0);
  await afterPage.close();
});
