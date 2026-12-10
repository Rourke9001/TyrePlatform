import { expect, test, type Page } from "@playwright/test";

import { actAsUser } from "./admin";
import { done, PRESSURE, startInspection, TREADS } from "./captureSteps";
import {
  apiGet,
  apiPost,
  configFor,
  createUnit,
  nominateSandboxDriver,
  sandboxCatalogue,
  sandboxDepot,
  ACTOR,
  CONTROLLER,
  DRIVER_ACTOR,
  SANDBOX_DRIVER,
  type AxleConfiguration,
} from "./sandbox";

// TYRE-448: a driver flags the tyre, notes damage and takes a photograph on
// the tyre sheet; the office sees the report, the damage type and the
// photograph. Sandbox Fleet, never BAC (TYRE-80), on a unit this run
// creates; serial, and on the android project alone, since capture is
// judged at phone size and a second project would repeat the writes.
test.describe.configure({ mode: "serial" });

test.skip(
  ({ isMobile, browserName }) => !isMobile || browserName !== "chromium",
  "a writing spec runs on one project; capture is judged on the Pixel 7",
);

// Unique per run: DR-003 refuses a reused fleet number.
const RUN = Date.now().toString().slice(-6);
const FLEET = `T448-${RUN}`;

interface Context {
  positions: { id: string; code: string; isSpare: boolean }[];
}

// A photograph as a phone's camera would hand one over, made by the page's
// own canvas (photos.spec.ts makes its own the same way).
async function jpegFromPage(page: Page): Promise<Buffer> {
  const bytes = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 48;
    canvas.height = 32;
    const ctx = canvas.getContext("2d");
    if (ctx === null) throw new Error("no 2d context");
    ctx.fillStyle = "#336699";
    ctx.fillRect(0, 0, 48, 32);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.7));
    if (blob === null) throw new Error("no JPEG from the canvas");
    return [...new Uint8Array(await blob.arrayBuffer())];
  });
  return Buffer.from(bytes);
}

test("a driver flags the tyre, notes damage and takes a photograph; the office sees all three", async ({
  page,
}) => {
  await actAsUser(page, CONTROLLER);
  const configs = (await apiGet(page, "/api/axle-configurations")) as AxleConfiguration[];
  const unitId = await createUnit(page, FLEET, "HORSE", configFor(configs, "HORSE_6X4"));
  const { sizeId, patternId } = await sandboxCatalogue(page);
  const stock = (await apiPost(page, "/api/tyres", {
    quantity: 1,
    sizeId,
    patternId,
    newTreadMm: "18.0",
    depotId: await sandboxDepot(page),
  })) as { tyres: { id: string }[] };
  const task = await nominateSandboxDriver(page, unitId);
  const context = (await apiGet(page, `/api/capture/vehicles/${unitId}`, DRIVER_ACTOR)) as Context;
  const position = context.positions.find((p) => !p.isSpare);
  if (position === undefined) throw new Error(`no running position on ${FLEET}`);
  await apiPost(page, `/api/vehicles/${unitId}/fitments`, {
    tyreId: stock.tyres[0].id,
    positionId: position.id,
    treadMm: "16",
    mountOrientation: "UNKNOWN",
    odometer: 900,
  });

  await actAsUser(page, SANDBOX_DRIVER);
  await startInspection(page, { vehicleId: unitId, taskId: task.id });
  await page.locator(`[data-position-id="${position.id}"]`).click();
  const anySheet = page.getByRole("region", { name: /^Position \d/ });
  const named = await anySheet.getAttribute("aria-label");
  if (named === null) throw new Error("no position sheet opened");
  const sheet = page.getByRole("region", { name: named, exact: true });

  const differs = sheet.getByRole("button", { name: "Not the tyre I expected" });
  await differs.click();
  await expect(differs).toHaveAttribute("aria-pressed", "true");

  await sheet.getByRole("button", { name: "Damage", exact: true }).click();
  await sheet.getByRole("radio", { name: "Cut" }).click();
  await sheet.getByRole("textbox", { name: /^Note/ }).fill("e2e cut");
  await expect(sheet.getByRole("button", { name: "Damage: Cut" })).toBeVisible();

  const jpeg = await jpegFromPage(page);
  const chooser = page.waitForEvent("filechooser");
  await sheet.getByRole("button", { name: "Photo", exact: true }).click();
  await (await chooser).setFiles({ name: "tyre.jpg", mimeType: "image/jpeg", buffer: jpeg });
  await expect(sheet.getByText("On phone")).toHaveCount(1);

  // Only now the readings: a clean tyre closes itself after the pressure,
  // and the open damage panel is what holds this sheet open (red team I4).
  const field = (n: number) => page.getByLabel(`Tread reading ${n} of ${TREADS.length}`);
  for (const [i, digits] of TREADS.entries()) {
    for (const d of digits) await page.getByRole("button", { name: d, exact: true }).click();
    const next = i + 1 < TREADS.length ? field(i + 2) : page.getByLabel("Pressure");
    await expect(next).toHaveAttribute("aria-current", "true");
  }
  for (const d of PRESSURE) await page.getByRole("button", { name: d, exact: true }).click();
  // A warning holds the sheet for its answer first.
  const close = sheet.getByRole("button", { name: /^(Seen it|Done) ›$/ });
  while ((await sheet.count()) > 0 && (await close.count()) > 0) {
    await close.first().click();
  }
  await expect(sheet).toBeHidden();
  // The walk opens the next tyre itself; this run reads one.
  await anySheet.getByRole("button", { name: "Close", exact: true }).click();
  await expect(anySheet).toHaveCount(0);

  await page.getByRole("button", { name: /review and submit/i }).click();
  await expect(page.getByRole("button", { name: /damage, Cut/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /not the tyre expected/ })).toBeVisible();
  await page.getByRole("button", { name: /submit inspection/i }).click();
  await expect(done(page)).toContainText("Inspection sent");

  await actAsUser(page, CONTROLLER);
  await page.goto("/fleet/rigs");
  const report = page.getByRole("listitem").filter({ hasText: `the tyre at ${FLEET} position` });
  await expect(report).toHaveCount(1);
  await report.getByLabel(/^Reason/).fill("e2e: checked and the record is right");
  await report.getByRole("button", { name: "Dismiss" }).click();
  await expect(page.getByRole("status").filter({ hasText: "was dismissed" })).toBeVisible();
  await expect(report).toHaveCount(0);

  const listed = (await apiGet(page, `/api/vehicles/${unitId}/inspections`, ACTOR)) as {
    latestInspectionId: string | null;
  };
  const inspectionId = listed.latestInspectionId;
  if (inspectionId === null) throw new Error(`no inspection on ${FLEET}`);
  // The photograph sends after the inspection is acknowledged, from the
  // phone's queue; the office lists it once it has arrived.
  await expect
    .poll(async () => {
      const detail = (await apiGet(
        page,
        `/api/vehicles/${unitId}/inspections/${inspectionId}`,
        ACTOR,
      )) as { readings: { photos?: unknown[] }[] };
      return detail.readings.reduce((n, r) => n + (r.photos ?? []).length, 0);
    })
    .toBe(1);
  await page.goto(`/fleet/units/${unitId}/inspections/${inspectionId}`);
  await expect(page.getByText("Cut", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Show 1 photo" })).toBeVisible();

  const raised = (await apiGet(
    page,
    `/api/exceptions?vehicle=${unitId}&rule=FR-EXC-028`,
    ACTOR,
  )) as { exceptions: { id: string }[] };
  expect(raised.exceptions).toHaveLength(1);
  await page.goto(`/exceptions/${raised.exceptions[0].id}`);
  await expect(page.getByText(/^Damage: Cut\. Note: e2e cut\. Last seen /)).toBeVisible();
});
