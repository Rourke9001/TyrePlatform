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

// TYRE-92/93/94's fitment surface (Jira), on Sandbox Fleet, never BAC
// (TYRE-80). Serial: disposes Sandbox horse sbveh1, so make e2e's db-reset
// first is load-bearing; no other spec references sbveh1.
test.describe.configure({ mode: "serial" });

// Seed-derived ids, per admin.ts: md5('sbveh1') (fleet HORSE, SBX001GP, a 6x4
// truck tractor that records an odometer) and md5('sbveh2') (fleet LINK6,
// SBX002GP, a 2-axle trailer that does not).
const HORSE = "e66c342e-9472-65ce-752d-78b4035c4ec0";
const TRAILER = "a8f398e2-2ede-a028-986b-22b86f1d36d5";

// One fact of a history entry, matched whole: facts are joined with " · ",
// so a bare substring would let "500 km (Measured)" pass on "1,500 km
// (Measured)" (docs/lessons.md, 2026-09-29).
function fact(text: string): RegExp {
  return new RegExp(`(^|· )${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( ·|$)`, "m");
}

function panel(page: Page, positionCode: string) {
  return page.getByRole("region", { name: `Position ${positionCode}` });
}

// UnitPlan groups mounted positions by axle and spares separately, so an axle
// group's buttons are exactly the non-spare ones. Codes are read, not
// assumed: axle configurations are tenant data (FR-VEH-002).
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
      // UnitPlan states occupancy in the label as `Position {code}: {occupant}`.
      code: label.replace(/^Position /, "").replace(/:.*$/, ""),
    });
  }
  return found;
}

test.beforeEach(async ({ page }) => {
  await actAsUser(page, CONTROLLER);
});

test("a controller fits, rotates, removes, dispatches, retreads and disposes", async ({ page }) => {
  // Sandbox seeds no tyres, so the flow buys its own stock first. Three, and
  // the codes the platform issues are captured here because a GENERATED
  // policy (D12) means nothing downstream can name a tyre the operator chose.
  await page.goto("/fleet/tyres/new");
  await page.getByLabel(/quantity/i).fill("3");
  await page.getByLabel("Size", { exact: true }).selectOption({ label: SANDBOX_SIZE });
  await page.getByLabel("Pattern", { exact: true }).selectOption({ label: SANDBOX_PATTERN });
  await page.getByLabel("New tread (mm)").fill("18.0");
  await page.getByLabel("Depot", { exact: true }).selectOption({ label: SANDBOX_DEPOT });
  // Received ten days back, so the trailer's fit below can be recorded for
  // five days back without predating the receipt (FR-FIT-016 as amended).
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

  // The unit list is the way into a unit (D7), so the trailer is reached by
  // the row link rather than by typing its id.
  await page.goto("/fleet");
  await page.getByRole("link", { name: /SBX002GP/ }).click();
  await expect(page).toHaveURL(new RegExp(TRAILER));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("LINK6");

  const trailerPositions = await mountedPositions(page);
  const [trailerFirst] = trailerPositions;
  await page.locator(`[data-position-id="${trailerFirst.id}"]`).click();
  const trailerPanel = panel(page, trailerFirst.code);
  await expect(trailerPanel.getByRole("combobox", { name: "Tyre" })).toBeVisible();
  // TY009's converse: a trailer carries no odometer, so the fit form must not
  // ask for one. Asserted against a form that has already rendered its tyre
  // picker, so an absent field cannot mean an absent form.
  await expect(trailerPanel.getByLabel("Odometer")).toHaveCount(0);

  await trailerPanel.getByRole("combobox", { name: "Tyre" }).selectOption({ label: stockA });
  await trailerPanel.getByLabel("Tread (mm)").fill("14");
  // CHG-010: which sidewall carries the mark is recorded at the fit.
  // PositionPanel's radios start on UNKNOWN (D13), so this is asserted rather
  // than left untouched; the read-back at the closed leg below is what earns
  // it.
  await trailerPanel.getByRole("radio", { name: "Mark inboard" }).check();
  // U253: the fit is the job card's, five days back, and says why it is late.
  await trailerPanel.getByLabel("Occurred on").fill(await tenantDayAgo(page, 5));
  await trailerPanel.getByLabel("Why it is recorded late").fill("fitted from the job card");
  await Promise.all([
    posted(page, new RegExp(`^/api/vehicles/${TRAILER}/fitments$`)),
    trailerPanel.getByRole("button", { name: "Fit tyre" }).click(),
  ]);
  await expect(
    trailerPanel.getByText(`${stockA} was fitted to ${trailerFirst.code}.`, { exact: true }),
  ).toBeVisible();
  // app.fit_tyre's three advisories are all silent here: the three tyres were
  // received together on one size, the casing is new, and the dual mate is
  // empty. So a warning on this fit would mean a rule fired that should not
  // (FR-FIT-005).
  await expect(page.getByRole("status", { name: "Warnings" })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: tileName(trailerFirst.code, stockA) }),
  ).toBeVisible();

  await page.goto("/fleet");
  await page.getByRole("link", { name: /SBX001GP/ }).click();
  await expect(page).toHaveURL(new RegExp(HORSE));
  const horsePositions = await mountedPositions(page);
  const [horseFirst, horseSecond] = horsePositions;

  // One leg states its orientation and the other leaves the radios alone, so
  // the rotation below has two different mountings to carry rather than one
  // repeated (TYRE-128).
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
    // Proof the fit landed: RotateForm below builds its rows from the same
    // occupant read, so both fitments must be visible here first.
    await expect(page.getByRole("button", { name: tileName(position.code, code) })).toBeVisible();
  }

  // D13: an orientation nobody asserted is recorded and rendered as UNKNOWN,
  // never the mounting the other leg claims. Keyed on the Removed cell, which
  // is what distinguishes an open leg from a closed one.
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

  // FR-FIT-010: one set of moves, applied whole; targets are named by
  // position id. Every name is matched exactly: the horse's codes run to 10,
  // so a non-exact "Rotate 1" would resolve two positions and fail strict
  // mode rather than silently act on the wrong row.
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
  // Scoped to the rotate section: the position panel offers an odometer of
  // its own, and the unit has one reading at the moment of the rotation.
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

  // CR-012: the closed legs carry distance and its source in one cell; 900 km
  // is 251000 less the 250100 fit odometer, measured because the horse
  // records one. Keyed on the Reason cell, not row text, so an unrelated
  // "rotation" mention cannot satisfy it.
  const rotated = page
    .getByRole("row")
    .filter({ has: page.getByRole("cell", { name: "Rotation", exact: true }) });
  await expect(rotated).toHaveCount(2);
  for (const code of [stockB, stockC]) {
    await expect(rotated.filter({ hasText: code })).toContainText("900 km (Measured)");
  }

  // The mounting travels with the casing, not the position: a rotation
  // carries the closing fitment's orientation onto the row it opens
  // (CHG-010, TYRE-128).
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

  // FR-FIT-008: the reasons a removal may state are tenant configuration.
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
  // CR-012 again, from the other side: a trailer's leg has no odometer to
  // difference, so the cell states the absence rather than a number.
  const trailerLeg = page.getByRole("row").filter({ hasText: stockA });
  await expect(trailerLeg.getByRole("cell", { name: "Unavailable", exact: true })).toBeVisible();
  // CHG-010, read back off the closed leg: the orientation picked at the fit
  // is a fact about the mounting the register keeps, so the radio is worth
  // exercising only if something downstream shows what it recorded.
  await expect(trailerLeg.getByRole("cell", { name: "Mark inboard", exact: true })).toBeVisible();
  // Both legs landed on the days they were recorded for, read as the
  // tenant's own day counts (FR-TYR-017, rule 6).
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
  // U1/U2's UI contract: a dispatch is from REMOVED only, and a casing that
  // is back in stock is neither returned again nor sent anywhere off site.
  // The row offers what an in-stock tyre accepts: a transfer and a disposal.
  await expect(casingA.getByRole("radiogroup", { name: "Destination" })).toHaveCount(0);
  await expect(casingA.getByRole("button", { name: "Return to stock" })).toHaveCount(0);
  await expect(casingA.getByRole("button", { name: "Transfer", exact: true })).toBeVisible();
  await expect(casingA.getByRole("combobox", { name: `Disposal for ${stockA}` })).toBeVisible();

  // U286 answers 1 and 3: the casing moves to Sandbox's store from its row,
  // and the register names its new location straight after (TYRE-100).
  // Sandbox only, because BAC's rows are the fixture.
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

  // The rotation left this casing on the horse's second position.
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

  // FR-FIT-011: a removed casing goes to the retreader. The depot picker
  // offers only depots app.dispatch_tyre would accept for the destination, so
  // the list is waited for rather than assumed.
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

  // 000033's future-date guard, rendered verbatim (ADR-0012): sentOn ahead of
  // the tenant's today is refused as TY014, never clamped. A fixed far-future
  // date, not the browser's tomorrow: app.tenant_today (Africa/Johannesburg)
  // is already tomorrow for the last two UTC hours of each day.
  await casingB.getByLabel("Sent on").fill("2999-01-01");
  await Promise.all([
    postedRefusal(page, /^\/api\/tyres\/[^/]+\/dispatch$/),
    casingB.getByRole("button", { name: "Dispatch" }).click(),
  ]);
  await expect(casingB.getByRole("alert")).toHaveText(
    "a casing is sent on or before today, never on a future date",
  );

  // Sent on is left at its default so app.dispatch_tyre stamps the tenant's
  // own today (rule 6) rather than a date read off the browser clock.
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
  // The display-code column is a row header, which getByRole("cell") skips,
  // so the header list runs one index ahead of the cells; look up "Days out"
  // by name rather than by position, so an added column still resolves.
  const columns = await page.getByRole("columnheader").allTextContents();
  const daysOut = columns.indexOf("Days out");
  expect(daysOut).toBeGreaterThan(0);
  // "0" or "1", never asserted equal: the dispatch above and this read both
  // take the tenant's civil today, but a run straddling the tenant's midnight
  // between the two calls can tick that day over once (TYRE-121).
  await expect(job.getByRole("cell").nth(daysOut - 1)).toHaveText(/^[01]$/);

  // The returned-on date comes from the job the dispatch opened, which the
  // API carries as the tenant's own civil date: a date typed from this
  // process's clock would be a day out whenever the two disagree (rule 6).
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
  // B23, U225: stockB went out on SBX Drive, a new-tyre pattern, so the
  // return names the retread pattern it came back on.
  await job.getByLabel(`Pattern for ${stockB}`).selectOption({ label: "SBX Retread" });
  await Promise.all([
    posted(page, /^\/api\/retread-jobs\/[^/]+\/return$/),
    job.getByRole("button", { name: "Log return" }).click(),
  ]);
  await expect(
    page.getByText(`The return for ${stockB} was logged.`, { exact: true }),
  ).toBeVisible();

  // An accepted casing comes back as stock, not as a fitted tyre. The count
  // itself has no cell on the register, so BR-FIT-009's cap, the reason a
  // count is kept at all, is checked against the read the screen renders.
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

  // FR-VEH-006: parking a unit stops it being issued inspection tasks. No
  // task schedule is seeded on Sandbox, so the status itself is the claim
  // this can check, on screen and in the read behind it.
  await page.goto(`/fleet/units/${HORSE}`);
  const statusForm = page.getByRole("region", { name: "Status" });
  await statusForm.getByRole("combobox", { name: "Status" }).selectOption("PARKED");
  await Promise.all([
    posted(page, new RegExp(`^/api/vehicles/${HORSE}/status$`)),
    statusForm.getByRole("button", { name: "Set status" }).click(),
  ]);
  await expect(statusForm.getByText("The status was changed.", { exact: true })).toBeVisible();
  // The select follows the unit's status when another write moves it
  // (comment 13617), so it cannot say on its own that this write landed; the
  // confirmation and the unit read are what can say the status moved.
  expect((await apiGet(page, `/api/vehicles/${HORSE}`)) as { status: string }).toMatchObject({
    status: "PARKED",
  });

  // INV-2: the unit is empty at the moment it is disposed, and the refusal
  // counts what is still on it. app.set_vehicle_status' sentence is rendered
  // verbatim (ADR-0012), so it is pinned verbatim here.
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

  // A precondition on the control, not a claim about the server: the refused
  // submit and the removal that followed both leave the form mounted, and
  // this click means nothing unless it is still sending DISPOSED.
  await expect(statusForm.getByRole("combobox", { name: "Status" })).toHaveValue("DISPOSED");
  await Promise.all([
    posted(page, new RegExp(`^/api/vehicles/${HORSE}/status$`)),
    statusForm.getByRole("button", { name: "Set status" }).click(),
  ]);
  await expect(statusForm.getByText("The status was changed.", { exact: true })).toBeVisible();
  await expect(statusForm.getByRole("alert")).toHaveCount(0);
  // VehicleList renders no status, so the disposal is confirmed against the
  // unit read rather than against a cell that does not exist.
  expect((await apiGet(page, `/api/vehicles/${HORSE}`)) as { status: string }).toMatchObject({
    status: "DISPOSED",
  });

  // TYRE-287: stockB's record holds a receipt, a rotation, a removal and an
  // accepted retread, the definition of done's tyre, so it is opened from
  // its code in the register and read newest first (Sandbox only).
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
    // The pattern it was received on, then the one it came back on (U227).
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
