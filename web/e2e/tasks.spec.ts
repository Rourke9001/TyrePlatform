import { expect, test } from "@playwright/test";

import { actAsUser } from "./admin";
import {
  apiGet,
  configFor,
  createUnit,
  postedResponse,
  submitMinimalInspection,
  CONTROLLER,
  DRIVER_ACTOR,
  SANDBOX_DRIVER,
  type AxleConfiguration,
  type CaptureContext,
} from "./sandbox";

test.describe.configure({ mode: "serial" });

test.skip(
  ({ browserName, isMobile }) => browserName !== "chromium" || isMobile,
  "a writing spec runs on one project; this is the fleet screen, judged at desktop size",
);

const RUN = Date.now().toString().slice(-6);
const HORSE_FLEET = `T6H-${RUN}`;

test.beforeEach(async ({ page }) => {
  await actAsUser(page, CONTROLLER);
});

test("a controller schedules the Sandbox driver and the driver's submit closes the task", async ({
  page,
  browser,
}) => {
  const configs = (await apiGet(page, "/api/axle-configurations")) as AxleConfiguration[];
  const horseId = await createUnit(page, HORSE_FLEET, "HORSE", configFor(configs, "HORSE_6X4"));

  await page.goto(`/fleet/units/${horseId}`);
  const schedule = page.getByRole("region", { name: "Schedule an inspection" });
  await schedule.getByLabel("Driver", { exact: true }).selectOption(SANDBOX_DRIVER);
  await expect(schedule.getByLabel("Due", { exact: true })).toHaveValue("");
  const [scheduled] = await Promise.all([
    postedResponse(page, /^\/api\/vehicles\/[^/]+\/inspection-tasks$/),
    schedule.getByRole("button", { name: "Schedule inspection", exact: true }).click(),
  ]);
  expect(scheduled.ok(), await scheduled.text()).toBeTruthy();
  const task = (await scheduled.json()) as { id: string };

  await expect(schedule.getByRole("status")).toHaveText(
    /Inspection scheduled for Sandbox Driver, due /,
  );

  const taskTable = page
    .getByRole("region", { name: "Open inspections", exact: true })
    .getByRole("table");
  const taskRow = taskTable.getByRole("row").filter({ hasText: "Sandbox Driver" });
  await expect(taskRow).toContainText("Open");

  const driverContext = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const driverPage = await driverContext.newPage();
  await actAsUser(driverPage, SANDBOX_DRIVER);
  await driverPage.goto("/my");
  const link = driverPage.getByRole("link", { name: new RegExp(`^${HORSE_FLEET}, due `) });
  await expect(link).toBeVisible();
  await expect(link).not.toContainText("(overdue)");

  await link.click();
  await expect(driverPage).toHaveURL(new RegExp(`/capture/${horseId}\\?taskId=${task.id}$`));
  await expect(driverPage.getByRole("heading", { name: HORSE_FLEET })).toBeVisible();

  const captureContext = (await apiGet(
    driverPage,
    `/api/capture/vehicles/${horseId}`,
    DRIVER_ACTOR,
  )) as CaptureContext;
  const running = captureContext.positions.filter((p) => !p.isSpare);
  expect(running, `no running position on ${HORSE_FLEET}`).not.toHaveLength(0);
  const treadCount = captureContext.config.treadReadingCount;
  expect(typeof treadCount, "the tenant's configured tread_reading_count").toBe("number");

  const submitted = await submitMinimalInspection(driverPage, DRIVER_ACTOR, {
    vehicleId: horseId,
    positionId: running[0].id,
    treadCount,
    task_id: task.id,
  });
  expect(submitted.status(), await submitted.text()).toBe(201);

  await driverPage.goto("/my");
  const mine = (await apiGet(driverPage, "/api/my/tasks", DRIVER_ACTOR)) as { id: string }[];
  expect(mine.map((t) => t.id)).not.toContain(task.id);
  await expect(
    driverPage.getByText("Nothing due.").or(driverPage.getByRole("listitem").first()).first(),
  ).toBeVisible();
  await expect(
    driverPage.getByRole("link", { name: new RegExp(`^${HORSE_FLEET}, due `) }),
  ).toHaveCount(0);
  await driverContext.close();

  await page.reload();
  await expect(page.getByText("No open inspections.")).toBeVisible();
  expect(await apiGet(page, `/api/vehicles/${horseId}/inspection-tasks`)).toEqual([]);
});
