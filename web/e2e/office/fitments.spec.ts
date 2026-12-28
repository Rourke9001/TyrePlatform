import { expect, test, type Page } from "@playwright/test";

import { actAsSandboxUser } from "../admin";
import {
  apiGet,
  cellUnder,
  configFor,
  createUnit,
  postSucceeded,
  sandboxDepot,
  postedRefusal,
  SANDBOX_CONTROLLER,
  SANDBOX_DEPOT,
  SANDBOX_PATTERN,
  SANDBOX_STORE,
  SANDBOX_SIZE,
  tenantDayAgo,
  tileNameWithAnyCondition,
  uniqueRunSuffix,
  type AxleConfiguration,
} from "../sandbox";

test.describe.configure({ mode: "serial" });

const RUN = uniqueRunSuffix();
const HORSE_FLEET = `F6H-${RUN}`;
const TRAILER_FLEET = `F6T-${RUN}`;
const zeroOrOneIfMidnightPassed = /^[01]$/;

interface PlanPosition {
  id: string;
  code: string;
}

let horseId: string;
let trailerId: string;
let stockA: string;
let stockB: string;
let stockC: string;
let trailerFirst: PlanPosition;
let horseFirst: PlanPosition;
let horseSecond: PlanPosition;

function wholeFactPattern(text: string): RegExp {
  return new RegExp(`(^|· )${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( ·|$)`, "m");
}

function panel(page: Page, positionCode: string) {
  return page.getByRole("region", { name: `Position ${positionCode}` });
}

async function runningPositions(page: Page): Promise<PlanPosition[]> {
  const buttons = page
    .getByRole("group", { name: "Unit plan view" })
    .getByRole("group", { name: /^Axle / })
    .locator("[data-position-id]");
  await expect(buttons.first()).toBeVisible();
  const found: PlanPosition[] = [];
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
  await actAsSandboxUser(page, SANDBOX_CONTROLLER);
});

function stillFittedRows(page: Page) {
  return page
    .getByRole("row")
    .filter({ has: page.getByRole("cell", { name: "Still fitted", exact: true }) });
}

test("a controller receives three tyres and fits them to a trailer and a horse", async ({
  page,
}) => {
  const configs = (await apiGet(page, "/api/axle-configurations")) as AxleConfiguration[];
  const depotId = await sandboxDepot(page);
  horseId = await createUnit(page, HORSE_FLEET, "HORSE", configFor(configs, "HORSE_6X4"), depotId);
  trailerId = await createUnit(
    page,
    TRAILER_FLEET,
    "TRAILER",
    configFor(configs, "TRAILER_2AXLE"),
    depotId,
  );

  await test.step("three tyres are received with a date ten days back", async () => {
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
      postSucceeded(page, /^\/api\/tyres$/),
      page.getByRole("button", { name: /^receive$/i }).click(),
    ]);
    const issued = page.getByRole("status").getByRole("listitem");
    await expect(issued).toHaveCount(3);
    [stockA, stockB, stockC] = (await issued.allTextContents()).map((t) => t.trim());
  });

  await test.step("a late fit on the trailer asks for a reason and no odometer", async () => {
    await page.goto("/fleet");
    await page.getByRole("link", { name: new RegExp(TRAILER_FLEET) }).click();
    await expect(page).toHaveURL(new RegExp(trailerId));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(TRAILER_FLEET);

    [trailerFirst] = await runningPositions(page);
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
      postSucceeded(page, new RegExp(`^/api/vehicles/${trailerId}/fitments$`)),
      trailerPanel.getByRole("button", { name: "Fit tyre" }).click(),
    ]);
    await expect(
      trailerPanel.getByText(`${stockA} was fitted to ${trailerFirst.code}.`, { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("status", { name: "Warnings" })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: tileNameWithAnyCondition(trailerFirst.code, stockA) }),
    ).toBeVisible();
  });

  await test.step("two tyres are fitted to the horse at its odometer", async () => {
    await page.goto("/fleet");
    await page.getByRole("link", { name: new RegExp(HORSE_FLEET) }).click();
    await expect(page).toHaveURL(new RegExp(horseId));
    [horseFirst, horseSecond] = await runningPositions(page);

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
        postSucceeded(page, new RegExp(`^/api/vehicles/${horseId}/fitments$`)),
        horsePanel.getByRole("button", { name: "Fit tyre" }).click(),
      ]);
      await expect(
        page.getByRole("button", { name: tileNameWithAnyCondition(position.code, code) }),
      ).toBeVisible();
    }
  });

  await test.step("the history says how each tyre is mounted", async () => {
    await expect(
      stillFittedRows(page)
        .filter({ hasText: stockB })
        .getByRole("cell", { name: "Mark outboard", exact: true }),
    ).toBeVisible();
    await expect(
      stillFittedRows(page)
        .filter({ hasText: stockC })
        .getByRole("cell", { name: "Unknown", exact: true }),
    ).toBeVisible();
  });
});

test("a controller swaps two tyres on the horse and each keeps its distance and its mounting", async ({
  page,
}) => {
  await page.goto(`/fleet/units/${horseId}`);

  await test.step("the rotation is applied", async () => {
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
      postSucceeded(page, new RegExp(`^/api/vehicles/${horseId}/rotations$`)),
      rotate.getByRole("button", { name: "Rotate" }).click(),
    ]);
    await expect(rotate.getByText("The rotation was applied.", { exact: true })).toBeVisible();
  });

  await test.step("each tyre shows at its new position", async () => {
    await expect(
      page.getByRole("button", { name: tileNameWithAnyCondition(horseFirst.code, stockC) }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: tileNameWithAnyCondition(horseSecond.code, stockB) }),
    ).toBeVisible();
  });

  await test.step("each closed leg keeps its distance and its mounting", async () => {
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
        stillFittedRows(page)
          .filter({ hasText: code })
          .getByRole("cell", { name: orientation, exact: true }),
      ).toBeVisible();
    }
  });
});

test("a tyre taken off the trailer late goes back to stock and on to another depot", async ({
  page,
}) => {
  await test.step("the removal is dated two days back and its distance is unavailable", async () => {
    await page.goto(`/fleet/units/${trailerId}`);
    await page.locator(`[data-position-id="${trailerFirst.id}"]`).click();
    const removalPanel = panel(page, trailerFirst.code);
    await removalPanel.getByRole("combobox", { name: "Reason" }).selectOption("damage");
    await removalPanel.getByLabel("Tread (mm)").fill("12");
    await removalPanel.getByLabel("Occurred on").fill(await tenantDayAgo(page, 2));
    await removalPanel.getByLabel("Why it is recorded late").fill("removed per the job card");
    await Promise.all([
      postSucceeded(page, /^\/api\/fitments\/[^/]+\/remove$/),
      removalPanel.getByRole("button", { name: "Remove tyre" }).click(),
    ]);
    await expect(
      removalPanel.getByText(`${stockA} was removed from ${trailerFirst.code}.`, { exact: true }),
    ).toBeVisible();
    const trailerLeg = page.getByRole("row").filter({ hasText: stockA });
    await expect(trailerLeg.getByRole("cell", { name: "Unavailable", exact: true })).toBeVisible();
    await expect(trailerLeg.getByRole("cell", { name: "Mark inboard", exact: true })).toBeVisible();
    const trailerLegs = (await apiGet(page, `/api/vehicles/${trailerId}/fitments`)) as {
      displayCode: string;
      fittedAgeDays: number;
      removedAgeDays: number | null;
    }[];
    expect(trailerLegs.find((l) => l.displayCode === stockA)).toMatchObject({
      fittedAgeDays: 5,
      removedAgeDays: 2,
    });
  });

  const casingA = page.getByRole("row").filter({ hasText: stockA });

  await test.step("the tyre returns to stock", async () => {
    await page.goto("/fleet/tyres");
    await expect(casingA.getByRole("cell", { name: "Removed", exact: true })).toBeVisible();
    await Promise.all([
      postSucceeded(page, /^\/api\/tyres\/[^/]+\/return$/),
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
  });

  await test.step("the tyre moves to another depot", async () => {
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
      postSucceeded(page, /^\/api\/tyres\/[^/]+\/transfer$/),
      casingA.getByRole("button", { name: "Transfer tyre" }).click(),
    ]);
    await expect(
      page.getByText(`Tyre ${stockA} was transferred to ${SANDBOX_STORE}.`, { exact: true }),
    ).toBeVisible();
    await expect(casingA.getByRole("cell", { name: SANDBOX_STORE, exact: true })).toBeVisible();
  });
});

test("a worn tyre goes to the retreader and comes back as a retread", async ({ page }) => {
  await test.step("the worn tyre comes off the horse", async () => {
    await page.goto(`/fleet/units/${horseId}`);
    await page.locator(`[data-position-id="${horseSecond.id}"]`).click();
    const wornPanel = panel(page, horseSecond.code);
    await wornPanel.getByRole("combobox", { name: "Reason" }).selectOption("worn_to_threshold");
    await wornPanel.getByLabel("Tread (mm)").fill("5");
    await wornPanel.getByLabel("Odometer").fill("251500");
    await Promise.all([
      postSucceeded(page, /^\/api\/fitments\/[^/]+\/remove$/),
      wornPanel.getByRole("button", { name: "Remove tyre" }).click(),
    ]);
    await expect(
      wornPanel.getByText(`${stockB} was removed from ${horseSecond.code}.`, { exact: true }),
    ).toBeVisible();
  });

  const casingB = page.getByRole("row").filter({ hasText: stockB });

  await test.step("the retreader is chosen", async () => {
    await page.goto("/fleet/tyres");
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
  });

  await test.step("a future date is refused", async () => {
    await casingB.getByLabel("Sent on").fill("2999-01-01");
    await Promise.all([
      postedRefusal(page, /^\/api\/tyres\/[^/]+\/dispatch$/),
      casingB.getByRole("button", { name: "Dispatch" }).click(),
    ]);
    await expect(casingB.getByRole("alert")).toHaveText(
      "a casing is sent on or before today, never on a future date",
    );
  });

  await test.step("a blank date sends it today", async () => {
    await casingB.getByLabel("Sent on").fill("");
    await Promise.all([
      postSucceeded(page, /^\/api\/tyres\/[^/]+\/dispatch$/),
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
  });

  await test.step("the return is logged with its cost, tread and pattern", async () => {
    await page.goto("/fleet/tyres/retreads");
    const job = page.getByRole("row").filter({ hasText: stockB });
    await expect(job.getByRole("cell", { name: "Sandbox Retreaders", exact: true })).toBeVisible();
    const daysOut = await cellUnder(page.getByRole("table"), job, "Days out");
    await expect(daysOut).toHaveText(zeroOrOneIfMidnightPassed);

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
      postSucceeded(page, /^\/api\/retread-jobs\/[^/]+\/return$/),
      job.getByRole("button", { name: "Log return" }).click(),
    ]);
    await expect(
      page.getByText(`The return for ${stockB} was logged.`, { exact: true }),
    ).toBeVisible();
  });

  await test.step("the tyre is in stock with one retread", async () => {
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
  });
});

test("a horse is parked, and is disposed only once its last tyre is off", async ({ page }) => {
  await page.goto(`/fleet/units/${horseId}`);
  const statusForm = page.getByRole("region", { name: "Status" });

  await test.step("the horse is parked", async () => {
    await statusForm.getByRole("combobox", { name: "Status" }).selectOption("PARKED");
    await Promise.all([
      postSucceeded(page, new RegExp(`^/api/vehicles/${horseId}/status$`)),
      statusForm.getByRole("button", { name: "Set status" }).click(),
    ]);
    await expect(statusForm.getByText("The status was changed.", { exact: true })).toBeVisible();
    expect((await apiGet(page, `/api/vehicles/${horseId}`)) as { status: string }).toMatchObject({
      status: "PARKED",
    });
  });

  await test.step("the disposal is refused while a tyre is fitted", async () => {
    await statusForm.getByRole("combobox", { name: "Status" }).selectOption("DISPOSED");
    await statusForm.getByLabel("Reason").fill("sold at auction");
    await statusForm.getByRole("button", { name: "Set status" }).click();
    const question = page.getByRole("dialog", { name: `Set ${HORSE_FLEET} to Disposed?` });
    await Promise.all([
      postedRefusal(page, new RegExp(`^/api/vehicles/${horseId}/status$`)),
      question.getByRole("button", { name: "Set to Disposed" }).click(),
    ]);
    await expect(question.getByRole("alert")).toHaveText(
      "this unit still has fitted tyres (1); they come off before it is disposed",
    );
    await question.getByRole("button", { name: "Keep it" }).click();
  });

  await test.step("the last tyre comes off", async () => {
    await page.locator(`[data-position-id="${horseFirst.id}"]`).click();
    const lastPanel = panel(page, horseFirst.code);
    await lastPanel.getByRole("combobox", { name: "Reason" }).selectOption("vehicle_disposal");
    await lastPanel.getByLabel("Tread (mm)").fill("10");
    await lastPanel.getByLabel("Odometer").fill("252000");
    await Promise.all([
      postSucceeded(page, /^\/api\/fitments\/[^/]+\/remove$/),
      lastPanel.getByRole("button", { name: "Remove tyre" }).click(),
    ]);
    await expect(
      lastPanel.getByText(`${stockC} was removed from ${horseFirst.code}.`, { exact: true }),
    ).toBeVisible();
  });

  await test.step("the disposal goes through", async () => {
    await expect(statusForm.getByRole("combobox", { name: "Status" })).toHaveValue("DISPOSED");
    await statusForm.getByRole("button", { name: "Set status" }).click();
    await Promise.all([
      postSucceeded(page, new RegExp(`^/api/vehicles/${horseId}/status$`)),
      page
        .getByRole("dialog", { name: `Set ${HORSE_FLEET} to Disposed?` })
        .getByRole("button", { name: "Set to Disposed" })
        .click(),
    ]);
    await expect(statusForm.getByText("The status was changed.", { exact: true })).toBeVisible();
    await expect(statusForm.getByRole("alert")).toHaveCount(0);
    expect((await apiGet(page, `/api/vehicles/${horseId}`)) as { status: string }).toMatchObject({
      status: "DISPOSED",
    });
  });
});

test("the tyre's history lists every event, the newest first, with its figures", async ({
  page,
}) => {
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
    await expect(entries.nth(i)).toContainText(wholeFactPattern(text), { useInnerText: true });
  }
});
