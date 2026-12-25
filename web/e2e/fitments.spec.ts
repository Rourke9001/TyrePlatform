import { expect, test, type Page } from "@playwright/test";

import { actAsUser } from "./admin";
import {
  apiGet,
  posted,
  postedRefusal,
  CONTROLLER,
  SANDBOX_DEPOT,
  SANDBOX_PATTERN,
  SANDBOX_STORE,
  SANDBOX_SIZE,
  tenantDayAgo,
  tileName,
} from "./sandbox";

test.describe.configure({ mode: "serial" });

const HORSE = "e66c342e-9472-65ce-752d-78b4035c4ec0";
const TRAILER = "a8f398e2-2ede-a028-986b-22b86f1d36d5";

function fact(text: string): RegExp {
  return new RegExp(`(^|· )${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( ·|$)`, "m");
}

function panel(page: Page, positionCode: string) {
  return page.getByRole("region", { name: `Position ${positionCode}` });
}

async function mountedPositions(page: Page): Promise<{ id: string; code: string }[]> {
  const buttons = page
    .getByRole("group", { name: "Unit plan view" })
    .getByRole("group", { name: /^Axle / })
    .locator("[data-position-id]");
  await expect(buttons.first()).toBeVisible();
  const found: { id: string; code: string }[] = [];
  for (const button of await buttons.all()) {
    const label = (await button.getAttribute("aria-label")) ?? "";
    found.push({
      id: (await button.getAttribute("data-position-id")) ?? "",
      code: label.replace(/^Position /, "").replace(/:.*$/, ""),
    });
  }
  return found;
}

test.beforeEach(async ({ page }) => {
  await actAsUser(page, CONTROLLER);
});

test("a controller fits, rotates, removes, dispatches, retreads and disposes", async ({ page }) => {
  await page.goto("/fleet/tyres/new");
  await page.getByLabel(/quantity/i).fill("3");
  await page.getByLabel("Size", { exact: true }).selectOption({ label: SANDBOX_SIZE });
  await page.getByLabel("Pattern", { exact: true }).selectOption({ label: SANDBOX_PATTERN });
  await page.getByLabel("New tread (mm)").fill("18.0");
  await page.getByLabel("Depot", { exact: true }).selectOption({ label: SANDBOX_DEPOT });
  await page
    .getByLabel("Received date (optional, blank is today)")
    .fill(await tenantDayAgo(page, 10));
  await Promise.all([
    posted(page, /^\/api\/tyres$/),
    page.getByRole("button", { name: /^receive$/i }).click(),
  ]);
  const issued = page.getByRole("status").getByRole("listitem");
  await expect(issued).toHaveCount(3);
  const [stockA, stockB, stockC] = (await issued.allTextContents()).map((t) => t.trim());

  await page.goto("/fleet");
  await page.getByRole("link", { name: /SBX002GP/ }).click();
  await expect(page).toHaveURL(new RegExp(TRAILER));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("LINK6");

  const trailerPositions = await mountedPositions(page);
  const [trailerFirst] = trailerPositions;
  await page.locator(`[data-position-id="${trailerFirst.id}"]`).click();
  const trailerPanel = panel(page, trailerFirst.code);
  await expect(trailerPanel.getByRole("combobox", { name: "Tyre" })).toBeVisible();
  await expect(trailerPanel.getByLabel("Odometer")).toHaveCount(0);

  await trailerPanel.getByRole("combobox", { name: "Tyre" }).selectOption({ label: stockA });
  await trailerPanel.getByLabel("Tread (mm)").fill("14");
  await trailerPanel.getByRole("radio", { name: "Mark inboard" }).check();
  await trailerPanel.getByLabel("Occurred on").fill(await tenantDayAgo(page, 5));
  await trailerPanel.getByLabel("Why it is recorded late").fill("fitted from the job card");
  await Promise.all([
    posted(page, new RegExp(`^/api/vehicles/${TRAILER}/fitments$`)),
    trailerPanel.getByRole("button", { name: "Fit tyre" }).click(),
  ]);
  await expect(
    trailerPanel.getByText(`${stockA} was fitted to ${trailerFirst.code}.`, { exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("status", { name: "Warnings" })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: tileName(trailerFirst.code, stockA) }),
  ).toBeVisible();

  await page.goto("/fleet");
  await page.getByRole("link", { name: /SBX001GP/ }).click();
  await expect(page).toHaveURL(new RegExp(HORSE));
  const horsePositions = await mountedPositions(page);
  const [horseFirst, horseSecond] = horsePositions;

  for (const [position, code, orientation] of [
    [horseFirst, stockB, "Mark outboard"],
    [horseSecond, stockC, null],
  ] as const) {
    await page.locator(`[data-position-id="${position.id}"]`).click();
    const horsePanel = panel(page, position.code);
    await horsePanel.getByRole("combobox", { name: "Tyre" }).selectOption({ label: code });
    await horsePanel.getByLabel("Tread (mm)").fill("16");
    if (orientation !== null) {
      await horsePanel.getByRole("radio", { name: orientation, exact: true }).check();
    }
    await horsePanel.getByLabel("Odometer").fill("250100");
    await Promise.all([
      posted(page, new RegExp(`^/api/vehicles/${HORSE}/fitments$`)),
      horsePanel.getByRole("button", { name: "Fit tyre" }).click(),
    ]);
    await expect(page.getByRole("button", { name: tileName(position.code, code) })).toBeVisible();
  }

  const stillFitted = page
    .getByRole("row")
    .filter({ has: page.getByRole("cell", { name: "Still fitted", exact: true }) });
  await expect(
    stillFitted
      .filter({ hasText: stockB })
      .getByRole("cell", { name: "Mark outboard", exact: true }),
  ).toBeVisible();
  await expect(
    stillFitted.filter({ hasText: stockC }).getByRole("cell", { name: "Unknown", exact: true }),
  ).toBeVisible();

  const rotate = page.getByRole("region", { name: "Rotate" });
  await rotate.getByRole("checkbox", { name: `Rotate ${horseFirst.code}`, exact: true }).check();
  await rotate.getByRole("checkbox", { name: `Rotate ${horseSecond.code}`, exact: true }).check();
  await rotate
    .getByRole("combobox", { name: `Target for ${horseFirst.code}`, exact: true })
    .selectOption(horseSecond.id);
  await rotate
    .getByRole("combobox", { name: `Target for ${horseSecond.code}`, exact: true })
    .selectOption(horseFirst.id);
  await rotate.getByLabel(`Tread for ${horseFirst.code}`, { exact: true }).fill("15");
  await rotate.getByLabel(`Tread for ${horseSecond.code}`, { exact: true }).fill("15");
  await rotate.getByLabel("Odometer").fill("251000");
  await Promise.all([
    posted(page, new RegExp(`^/api/vehicles/${HORSE}/rotations$`)),
    rotate.getByRole("button", { name: "Rotate" }).click(),
  ]);
  await expect(rotate.getByText("The rotation was applied.", { exact: true })).toBeVisible();

  await expect(page.getByRole("button", { name: tileName(horseFirst.code, stockC) })).toBeVisible();
  await expect(
    page.getByRole("button", { name: tileName(horseSecond.code, stockB) }),
  ).toBeVisible();

  const rotated = page
    .getByRole("row")
    .filter({ has: page.getByRole("cell", { name: "Rotation", exact: true }) });
  await expect(rotated).toHaveCount(2);
  for (const code of [stockB, stockC]) {
    await expect(rotated.filter({ hasText: code })).toContainText("900 km (Measured)");
  }

  for (const [code, orientation] of [
    [stockB, "Mark outboard"],
    [stockC, "Unknown"],
  ] as const) {
    await expect(
      rotated.filter({ hasText: code }).getByRole("cell", { name: orientation, exact: true }),
    ).toBeVisible();
    await expect(
      stillFitted.filter({ hasText: code }).getByRole("cell", { name: orientation, exact: true }),
    ).toBeVisible();
  }

  await page.goto(`/fleet/units/${TRAILER}`);
  await page.locator(`[data-position-id="${trailerFirst.id}"]`).click();
  const removalPanel = panel(page, trailerFirst.code);
  await removalPanel.getByRole("combobox", { name: "Reason" }).selectOption("damage");
  await removalPanel.getByLabel("Tread (mm)").fill("12");
  await removalPanel.getByLabel("Occurred on").fill(await tenantDayAgo(page, 2));
  await removalPanel.getByLabel("Why it is recorded late").fill("removed per the job card");
  await Promise.all([
    posted(page, /^\/api\/fitments\/[^/]+\/remove$/),
    removalPanel.getByRole("button", { name: "Remove tyre" }).click(),
  ]);
  await expect(
    removalPanel.getByText(`${stockA} was removed from ${trailerFirst.code}.`, { exact: true }),
  ).toBeVisible();
  const trailerLeg = page.getByRole("row").filter({ hasText: stockA });
  await expect(trailerLeg.getByRole("cell", { name: "Unavailable", exact: true })).toBeVisible();
  await expect(trailerLeg.getByRole("cell", { name: "Mark inboard", exact: true })).toBeVisible();
  const trailerLegs = (await apiGet(page, `/api/vehicles/${TRAILER}/fitments`)) as {
    displayCode: string;
    fittedAgeDays: number;
    removedAgeDays: number | null;
  }[];
  expect(trailerLegs.find((l) => l.displayCode === stockA)).toMatchObject({
    fittedAgeDays: 5,
    removedAgeDays: 2,
  });

  await page.goto("/fleet/tyres");
  const casingA = page.getByRole("row").filter({ hasText: stockA });
  await expect(casingA.getByRole("cell", { name: "Removed", exact: true })).toBeVisible();
  await Promise.all([
    posted(page, /^\/api\/tyres\/[^/]+\/return$/),
    casingA.getByRole("button", { name: "Return to stock" }).click(),
  ]);
  await expect(
    page.getByText(`Tyre ${stockA} was returned to stock.`, { exact: true }),
  ).toBeVisible();
  await expect(casingA.getByRole("cell", { name: "In stock", exact: true })).toBeVisible();
  await expect(casingA.getByRole("radiogroup", { name: "Destination" })).toHaveCount(0);
  await expect(casingA.getByRole("button", { name: "Return to stock" })).toHaveCount(0);
  await expect(casingA.getByRole("button", { name: "Transfer", exact: true })).toBeVisible();
  await expect(casingA.getByRole("combobox", { name: `Disposal for ${stockA}` })).toBeVisible();

  await expect(casingA.getByRole("cell", { name: SANDBOX_DEPOT, exact: true })).toBeVisible();
  await Promise.all([
    page.waitForResponse(
      (res) => new URL(res.url()).pathname === "/api/depots" && res.request().method() === "GET",
    ),
    casingA.getByRole("button", { name: "Transfer", exact: true }).click(),
  ]);
  await casingA
    .getByRole("combobox", { name: `Destination for ${stockA}` })
    .selectOption({ label: SANDBOX_STORE });
  await Promise.all([
    posted(page, /^\/api\/tyres\/[^/]+\/transfer$/),
    casingA.getByRole("button", { name: "Transfer tyre" }).click(),
  ]);
  await expect(
    page.getByText(`Tyre ${stockA} was transferred to ${SANDBOX_STORE}.`, { exact: true }),
  ).toBeVisible();
  await expect(casingA.getByRole("cell", { name: SANDBOX_STORE, exact: true })).toBeVisible();

  await page.goto(`/fleet/units/${HORSE}`);
  await page.locator(`[data-position-id="${horseSecond.id}"]`).click();
  const wornPanel = panel(page, horseSecond.code);
  await wornPanel.getByRole("combobox", { name: "Reason" }).selectOption("worn_to_threshold");
  await wornPanel.getByLabel("Tread (mm)").fill("5");
  await wornPanel.getByLabel("Odometer").fill("251500");
  await Promise.all([
    posted(page, /^\/api\/fitments\/[^/]+\/remove$/),
    wornPanel.getByRole("button", { name: "Remove tyre" }).click(),
  ]);
  await expect(
    wornPanel.getByText(`${stockB} was removed from ${horseSecond.code}.`, { exact: true }),
  ).toBeVisible();

  await page.goto("/fleet/tyres");
  const casingB = page.getByRole("row").filter({ hasText: stockB });
  await expect(casingB.getByRole("cell", { name: "Removed", exact: true })).toBeVisible();
  await Promise.all([
    page.waitForResponse(
      (res) => new URL(res.url()).pathname === "/api/depots" && res.request().method() === "GET",
    ),
    casingB.getByRole("radio", { name: "Retreader", exact: true }).check(),
  ]);
  await casingB
    .getByRole("combobox", { name: `Depot for ${stockB}` })
    .selectOption({ label: "Sandbox Retreaders" });

  await casingB.getByLabel("Sent on").fill("2999-01-01");
  await Promise.all([
    postedRefusal(page, /^\/api\/tyres\/[^/]+\/dispatch$/),
    casingB.getByRole("button", { name: "Dispatch" }).click(),
  ]);
  await expect(casingB.getByRole("alert")).toHaveText(
    "a casing is sent on or before today, never on a future date",
  );

  await casingB.getByLabel("Sent on").fill("");
  await Promise.all([
    posted(page, /^\/api\/tyres\/[^/]+\/dispatch$/),
    casingB.getByRole("button", { name: "Dispatch" }).click(),
  ]);
  await expect(
    page.getByText(`Tyre ${stockB} was sent to the retreader.`, { exact: true }),
  ).toBeVisible();
  await expect(casingB.getByRole("cell", { name: "At retreader", exact: true })).toBeVisible();
  await expect(
    casingB.getByRole("cell", {
      name: "At the retreader, log the return under Retreads",
      exact: true,
    }),
  ).toBeVisible();

  await page.goto("/fleet/tyres/retreads");
  const job = page.getByRole("row").filter({ hasText: stockB });
  await expect(job.getByRole("cell", { name: "Sandbox Retreaders", exact: true })).toBeVisible();
  const columns = await page.getByRole("columnheader").allTextContents();
  const daysOut = columns.indexOf("Days out");
  expect(daysOut).toBeGreaterThan(0);
  // The tenant's day can turn between the dispatch and this read.
  await expect(job.getByRole("cell").nth(daysOut - 1)).toHaveText(/^[01]$/);

  const openJobs = (await apiGet(page, "/api/retread-jobs?open=true")) as {
    displayCode: string;
    sentAt: string;
  }[];
  const sentOn = openJobs.find((j) => j.displayCode === stockB)?.sentAt ?? "";
  expect(sentOn).not.toEqual("");

  await job.getByRole("radio", { name: "Accepted" }).check();
  await job.getByLabel(`Report reference for ${stockB}`).fill("RT-1");
  await job.getByLabel(`Returned on for ${stockB}`).fill(sentOn);
  await job.getByLabel(`Retread cost for ${stockB}`).fill("2500.00");
  await job.getByLabel(`Post-tread for ${stockB}`).fill("16");
  await job.getByLabel(`Casing value for ${stockB}`).fill("800");
  await job.getByLabel(`Pattern for ${stockB}`).selectOption({ label: "SBX Retread" });
  await Promise.all([
    posted(page, /^\/api\/retread-jobs\/[^/]+\/return$/),
    job.getByRole("button", { name: "Log return" }).click(),
  ]);
  await expect(
    page.getByText(`The return for ${stockB} was logged.`, { exact: true }),
  ).toBeVisible();

  await page.goto("/fleet/tyres");
  await expect(
    page
      .getByRole("row")
      .filter({ hasText: stockB })
      .getByRole("cell", { name: "In stock", exact: true }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("row")
      .filter({ hasText: stockB })
      .getByRole("cell", { name: "SBX Retread", exact: true }),
  ).toBeVisible();
  const register = (await apiGet(page, "/api/tyres")) as {
    tyres: { displayCode: string; retreadCount: number }[];
  };
  expect(register.tyres.find((t) => t.displayCode === stockB)?.retreadCount).toBe(1);

  await page.goto(`/fleet/units/${HORSE}`);
  const statusForm = page.getByRole("region", { name: "Status" });
  await statusForm.getByRole("combobox", { name: "Status" }).selectOption("PARKED");
  await Promise.all([
    posted(page, new RegExp(`^/api/vehicles/${HORSE}/status$`)),
    statusForm.getByRole("button", { name: "Set status" }).click(),
  ]);
  await expect(statusForm.getByText("The status was changed.", { exact: true })).toBeVisible();
  expect((await apiGet(page, `/api/vehicles/${HORSE}`)) as { status: string }).toMatchObject({
    status: "PARKED",
  });

  await statusForm.getByRole("combobox", { name: "Status" }).selectOption("DISPOSED");
  await statusForm.getByLabel("Reason").fill("sold at auction");
  await Promise.all([
    postedRefusal(page, new RegExp(`^/api/vehicles/${HORSE}/status$`)),
    statusForm.getByRole("button", { name: "Set status" }).click(),
  ]);
  await expect(statusForm.getByRole("alert")).toHaveText(
    "this unit still has fitted tyres (1); they come off before it is disposed",
  );

  await page.locator(`[data-position-id="${horseFirst.id}"]`).click();
  const lastPanel = panel(page, horseFirst.code);
  await lastPanel.getByRole("combobox", { name: "Reason" }).selectOption("vehicle_disposal");
  await lastPanel.getByLabel("Tread (mm)").fill("10");
  await lastPanel.getByLabel("Odometer").fill("252000");
  await Promise.all([
    posted(page, /^\/api\/fitments\/[^/]+\/remove$/),
    lastPanel.getByRole("button", { name: "Remove tyre" }).click(),
  ]);
  await expect(
    lastPanel.getByText(`${stockC} was removed from ${horseFirst.code}.`, { exact: true }),
  ).toBeVisible();

  await expect(statusForm.getByRole("combobox", { name: "Status" })).toHaveValue("DISPOSED");
  await Promise.all([
    posted(page, new RegExp(`^/api/vehicles/${HORSE}/status$`)),
    statusForm.getByRole("button", { name: "Set status" }).click(),
  ]);
  await expect(statusForm.getByText("The status was changed.", { exact: true })).toBeVisible();
  await expect(statusForm.getByRole("alert")).toHaveCount(0);
  expect((await apiGet(page, `/api/vehicles/${HORSE}`)) as { status: string }).toMatchObject({
    status: "DISPOSED",
  });

  await page.goto("/fleet/tyres");
  await page.getByRole("link", { name: stockB, exact: true }).click();
  await expect(page).toHaveURL(/\/fleet\/tyres\/[0-9a-f-]+\/history$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(stockB);
  const entries = page.getByRole("list", { name: "Tyre history" }).getByRole("listitem");
  await expect(entries).toHaveCount(7);
  const titles = [
    "Returned from retread",
    "Sent for retread",
    "Removed",
    "Rotated",
    "Fitted",
    "Code recorded",
    "Received",
  ];
  for (const [i, title] of titles.entries()) {
    await expect(entries.nth(i)).toContainText(title);
  }
  const facts: [number, string][] = [
    [0, `${SANDBOX_PATTERN} to SBX Retread`],
    [0, "Retread cost: R2,500.00"],
    [0, "Casing: R800.00"],
    [2, "Odometer 251,500 km"],
    [2, "500 km (Measured)"],
    [2, "Reason: Worn to threshold"],
    [3, "Odometer 251,000 km"],
    [3, "900 km (Measured)"],
    [5, `Code ${stockB}`],
  ];
  for (const [i, text] of facts) {
    await expect(entries.nth(i)).toContainText(fact(text), { useInnerText: true });
  }
});
