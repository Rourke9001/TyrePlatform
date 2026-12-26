import { expect, test, type Page } from "@playwright/test";

import { actAsSandboxUser } from "../admin";
import {
  apiGet,
  apiPost,
  configFor,
  createUnit,
  postSucceeded,
  sandboxCatalogue,
  sandboxDepot,
  tenantDayAgo,
  tileNameWithAnyCondition,
  SANDBOX_CONTROLLER,
  type AxleConfiguration,
  type Position,
  uniqueRunSuffix,
} from "../sandbox";

const RUN = uniqueRunSuffix();
const HORSE_FLEET = `R3H-${RUN}`;
const TRAILER_FLEET = `R3T-${RUN}`;

async function runningPositions(page: Page, unitId: string): Promise<Position[]> {
  const unit = (await apiGet(page, `/api/vehicles/${unitId}`)) as { positions: Position[] };
  const running = unit.positions.filter((p) => !p.isSpare);
  expect(running.length, `${unitId} has fewer than two running positions`).toBeGreaterThan(1);
  return running;
}

test.beforeEach(async ({ page }) => {
  await actAsSandboxUser(page, SANDBOX_CONTROLLER);
});

test("a controller rotates a casing onto the trailer of its own rig", async ({ page }) => {
  const configs = (await apiGet(page, "/api/axle-configurations")) as AxleConfiguration[];
  const horseId = await createUnit(page, HORSE_FLEET, "HORSE", configFor(configs, "HORSE_6X4"));
  const trailerId = await createUnit(
    page,
    TRAILER_FLEET,
    "TRAILER",
    configFor(configs, "TRAILER_2AXLE"),
  );

  await apiPost(page, "/api/combinations", {
    motiveVehicleId: horseId,
    towed: [{ vehicleId: trailerId }],
  });

  const { sizeId, patternId } = await sandboxCatalogue(page);
  const stock = (await apiPost(page, "/api/tyres", {
    quantity: 3,
    sizeId,
    patternId,
    newTreadMm: "18.0",
    depotId: await sandboxDepot(page),
  })) as {
    tyres: { id: string; displayCode: string }[];
  };
  const [travelling, staying, onTrailer] = stock.tyres;

  const horsePositions = await runningPositions(page, horseId);
  const trailerPositions = await runningPositions(page, trailerId);
  const [horseFirst, horseSecond] = horsePositions;
  const [trailerOccupied, trailerTarget] = trailerPositions;

  await apiPost(page, `/api/vehicles/${horseId}/fitments`, {
    tyreId: travelling.id,
    positionId: horseFirst.id,
    treadMm: "16",
    mountOrientation: "MARK_INBOARD",
    odometer: 250100,
  });
  await apiPost(page, `/api/vehicles/${horseId}/fitments`, {
    tyreId: staying.id,
    positionId: horseSecond.id,
    treadMm: "16",
    mountOrientation: "UNKNOWN",
    odometer: 250100,
  });
  await apiPost(page, `/api/vehicles/${trailerId}/fitments`, {
    tyreId: onTrailer.id,
    positionId: trailerOccupied.id,
    treadMm: "14",
    mountOrientation: "UNKNOWN",
  });

  await page.goto(`/fleet/units/${horseId}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(HORSE_FLEET);
  await expect(page.getByRole("link", { name: TRAILER_FLEET })).toHaveAttribute(
    "href",
    "/fleet/rigs",
  );

  const rotate = page.getByRole("region", { name: "Rotate" });
  await rotate.getByRole("checkbox", { name: `Rotate ${horseFirst.code}`, exact: true }).check();
  await rotate.getByRole("checkbox", { name: `Rotate ${horseSecond.code}`, exact: true }).check();

  const unitPicker = rotate.getByRole("combobox", { name: `Unit for ${horseFirst.code}` });
  await expect(unitPicker).toBeVisible();
  await unitPicker.selectOption({ label: TRAILER_FLEET });
  const targetPicker = rotate.getByRole("combobox", {
    name: `Target for ${horseFirst.code}`,
    exact: true,
  });
  await expect(targetPicker.getByRole("option", { name: trailerOccupied.code })).toHaveCount(0);
  await targetPicker.selectOption(trailerTarget.id);

  await rotate
    .getByRole("combobox", { name: `Target for ${horseSecond.code}`, exact: true })
    .selectOption(horseFirst.id);

  await rotate.getByLabel(`Tread for ${horseFirst.code}`, { exact: true }).fill("15");
  await rotate.getByLabel(`Tread for ${horseSecond.code}`, { exact: true }).fill("15");
  await expect(rotate.getByLabel(`Odometer for ${TRAILER_FLEET}`)).toHaveCount(0);
  await rotate.getByLabel(`Odometer for ${HORSE_FLEET}`).fill("251000");

  await Promise.all([
    postSucceeded(page, new RegExp(`^/api/vehicles/${horseId}/rotations$`)),
    rotate.getByRole("button", { name: "Rotate" }).click(),
  ]);
  await expect(rotate.getByText("The rotation was applied.", { exact: true })).toBeVisible();

  await expect(
    page.getByRole("button", {
      name: tileNameWithAnyCondition(horseFirst.code, staying.displayCode),
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: tileNameWithAnyCondition(horseSecond.code, "empty") }),
  ).toBeVisible();

  const closedByRotation = page
    .getByRole("row")
    .filter({ has: page.getByRole("cell", { name: "Rotation", exact: true }) });
  await expect(closedByRotation).toHaveCount(2);
  await expect(closedByRotation.filter({ hasText: travelling.displayCode })).toHaveCount(1);
  const stillFitted = page
    .getByRole("row")
    .filter({ has: page.getByRole("cell", { name: "Still fitted", exact: true }) });
  await expect(stillFitted.filter({ hasText: travelling.displayCode })).toHaveCount(0);
  await expect(stillFitted.filter({ hasText: staying.displayCode })).toHaveCount(1);

  await page.goto(`/fleet/units/${trailerId}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(TRAILER_FLEET);
  await expect(page.getByRole("link", { name: HORSE_FLEET })).toHaveAttribute(
    "href",
    "/fleet/rigs",
  );
  await expect(
    page.getByRole("button", {
      name: tileNameWithAnyCondition(trailerTarget.code, travelling.displayCode),
    }),
  ).toBeVisible();

  const arrived = page.getByRole("row").filter({ hasText: travelling.displayCode });
  await expect(arrived).toHaveCount(1);
  await expect(arrived.getByRole("cell", { name: trailerTarget.code, exact: true })).toBeVisible();
  await expect(arrived.getByRole("cell", { name: "Still fitted", exact: true })).toBeVisible();
  await expect(arrived.getByRole("cell", { name: "Mark inboard", exact: true })).toBeVisible();
});

test("a controller records a rotation for an earlier day with its reason", async ({ page }) => {
  const configs = (await apiGet(page, "/api/axle-configurations")) as AxleConfiguration[];
  const horseId = await createUnit(page, `R3D-${RUN}`, "HORSE", configFor(configs, "HORSE_6X4"));

  const { sizeId, patternId } = await sandboxCatalogue(page);
  const stock = (await apiPost(page, "/api/tyres", {
    quantity: 2,
    sizeId,
    patternId,
    newTreadMm: "18.0",
    depotId: await sandboxDepot(page),
    receivedDate: await tenantDayAgo(page, 10),
  })) as {
    tyres: { id: string; displayCode: string }[];
  };
  const [first, second] = await runningPositions(page, horseId);
  const fittedOn = await tenantDayAgo(page, 5);
  for (const [tyre, position] of [
    [stock.tyres[0], first],
    [stock.tyres[1], second],
  ] as const) {
    await apiPost(page, `/api/vehicles/${horseId}/fitments`, {
      tyreId: tyre.id,
      positionId: position.id,
      treadMm: "16",
      mountOrientation: "UNKNOWN",
      odometer: 250100,
      occurredOn: fittedOn,
      reason: "fitted from the job card",
    });
  }

  await page.goto(`/fleet/units/${horseId}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`R3D-${RUN}`);
  const rotate = page.getByRole("region", { name: "Rotate" });
  await rotate.getByRole("checkbox", { name: `Rotate ${first.code}`, exact: true }).check();
  await rotate.getByRole("checkbox", { name: `Rotate ${second.code}`, exact: true }).check();
  await rotate
    .getByRole("combobox", { name: `Target for ${first.code}`, exact: true })
    .selectOption(second.id);
  await rotate
    .getByRole("combobox", { name: `Target for ${second.code}`, exact: true })
    .selectOption(first.id);
  await rotate.getByLabel(`Tread for ${first.code}`, { exact: true }).fill("15");
  await rotate.getByLabel(`Tread for ${second.code}`, { exact: true }).fill("15");
  await rotate.getByLabel("Odometer").fill("251000");
  await rotate.getByLabel("Occurred on").fill(await tenantDayAgo(page, 3));
  await rotate.getByLabel("Why it is recorded late").fill("rotated at the depot, logged late");
  await Promise.all([
    postSucceeded(page, new RegExp(`^/api/vehicles/${horseId}/rotations$`)),
    rotate.getByRole("button", { name: "Rotate" }).click(),
  ]);
  await expect(rotate.getByText("The rotation was applied.", { exact: true })).toBeVisible();

  const closedByRotation = page
    .getByRole("row")
    .filter({ has: page.getByRole("cell", { name: "Rotation", exact: true }) });
  await expect(closedByRotation).toHaveCount(2);

  const legs = (await apiGet(page, `/api/vehicles/${horseId}/fitments`)) as {
    removedAt: string | null;
    fittedAgeDays: number;
    removedAgeDays: number | null;
  }[];
  expect(legs.filter((l) => l.removedAt === null).map((l) => l.fittedAgeDays)).toEqual([3, 3]);
  expect(legs.filter((l) => l.removedAt !== null).map((l) => l.removedAgeDays)).toEqual([3, 3]);
});
