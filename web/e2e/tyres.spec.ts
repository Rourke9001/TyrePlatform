import { expect, test } from "@playwright/test";

import { actAsOrgAdmin } from "./admin";
import { posted, SANDBOX_DEPOT, SANDBOX_PATTERN, SANDBOX_SIZE } from "./sandbox";

test.beforeEach(async ({ page }) => {
  await actAsOrgAdmin(page);
});

test("an admin receives a tyre, prices its receipt and scraps it on Sandbox", async ({ page }) => {
  await page.goto("/fleet/tyres/new");

  await expect(
    page.getByText(
      /the platform assigns the next code.*mark the sidewall with the code shown after saving/i,
    ),
  ).toBeVisible();
  await expect(page.getByLabel(/display code/i)).toHaveCount(0);

  await page.getByLabel(/quantity/i).fill("1");
  await page.getByLabel("Size", { exact: true }).selectOption({ label: SANDBOX_SIZE });
  await page.getByLabel("Pattern", { exact: true }).selectOption({ label: SANDBOX_PATTERN });
  await page.getByLabel("New tread (mm)").fill("25.0");
  await page.getByLabel("Depot", { exact: true }).selectOption({ label: SANDBOX_DEPOT });
  await page.getByRole("button", { name: /^receive$/i }).click();

  const status = page.getByRole("status");
  await expect(status).toBeVisible();
  const issuedCode = status.getByRole("listitem");
  await expect(issuedCode).toHaveText(/^SBX-\d{5}$/);
  const displayCode = ((await issuedCode.textContent()) ?? "").trim();

  await page.goto("/fleet/tyres");
  const row = page.getByRole("row", { name: new RegExp(displayCode) });
  await expect(row.getByText("Yes", { exact: true })).toBeVisible();
  await expect(row.getByRole("link", { name: "Price it on its receipt" })).toBeVisible();
  await expect(row.getByLabel(`Purchase price for ${displayCode}`)).toHaveCount(0);

  await page.goto("/fleet/tyres/receipts");
  const receipt = page.getByRole("row", { name: new RegExp(displayCode) });
  await receipt.getByRole("button", { name: "Record invoice" }).click();
  await receipt.getByLabel("Unit price").fill("550.00");
  await Promise.all([
    posted(page, /^\/api\/tyre-receipts\/[^/]+\/invoice$/),
    receipt.getByRole("button", { name: "Save invoice" }).click(),
  ]);
  await expect(page.getByRole("status")).toHaveText("Invoice recorded. 1 tyre priced.");

  await page.goto("/fleet/tyres");
  await expect(row.getByText("No", { exact: true })).toBeVisible();
  await expect(row.getByRole("link", { name: "Price it on its receipt" })).toHaveCount(0);

  await row.getByRole("combobox", { name: `Disposal for ${displayCode}` }).selectOption("SCRAPPED");
  await row.getByLabel(`Reason for ${displayCode}`).fill("worn beyond removal threshold");
  await Promise.all([
    page.waitForResponse(
      (res) =>
        /\/api\/tyres\/.+\/dispose$/.test(new URL(res.url()).pathname) &&
        res.request().method() === "POST",
    ),
    row.getByRole("button", { name: /^dispose$/i }).click(),
  ]);

  await expect(row.getByText("Scrapped", { exact: true })).toBeVisible();
});

test("a priced receive through the pickers is rated on the register", async ({ page }) => {
  await page.goto("/fleet/tyres/new");
  await page.getByLabel(/quantity/i).fill("1");
  await page.getByLabel("Size", { exact: true }).selectOption({ label: SANDBOX_SIZE });
  await page.getByLabel("Pattern", { exact: true }).selectOption({ label: SANDBOX_PATTERN });
  await page.getByLabel("New tread (mm)").fill("25.0");
  await page.getByLabel("Unit price").fill("4319.91");
  await expect(page.getByText("This is an invoice price.")).toBeVisible();
  await page.getByLabel("Depot", { exact: true }).selectOption({ label: SANDBOX_DEPOT });
  await Promise.all([
    posted(page, /^\/api\/tyres$/),
    page.getByRole("button", { name: /^receive$/i }).click(),
  ]);
  const issuedCode = page.getByRole("status").getByRole("listitem");
  await expect(issuedCode).toHaveText(/^SBX-\d{5}$/);
  const displayCode = ((await issuedCode.textContent()) ?? "").trim();

  await page.goto("/fleet/tyres");
  await expect(page.getByRole("columnheader", { name: "Cost per mm", exact: true })).toBeVisible();
  const columns = await page.getByRole("columnheader").allTextContents();
  const rateColumn = columns.indexOf("Cost per mm");
  expect(rateColumn).toBeGreaterThan(0);
  const row = page.getByRole("row", { name: new RegExp(displayCode) });
  await expect(row.getByRole("cell").nth(rateColumn - 1)).toHaveText("R205.7100 actual cost");
});

test("a received tyre waits in Codes to mark until its marking is recorded", async ({ page }) => {
  await page.goto("/fleet/tyres/new");
  await page.getByLabel(/quantity/i).fill("1");
  await page.getByLabel("Size", { exact: true }).selectOption({ label: SANDBOX_SIZE });
  await page.getByLabel("Pattern", { exact: true }).selectOption({ label: SANDBOX_PATTERN });
  await page.getByLabel("New tread (mm)").fill("25.0");
  await page.getByLabel("Depot", { exact: true }).selectOption({ label: SANDBOX_DEPOT });
  await Promise.all([
    posted(page, /^\/api\/tyres$/),
    page.getByRole("button", { name: /^receive$/i }).click(),
  ]);
  const issuedCode = page.getByRole("status").getByRole("listitem");
  await expect(issuedCode).toHaveText(/^SBX-\d{5}$/);
  const displayCode = ((await issuedCode.textContent()) ?? "").trim();

  await page.goto("/fleet/tyres");
  await page.getByRole("checkbox", { name: /^codes to mark/i }).check();
  const row = page.getByRole("row", { name: new RegExp(displayCode) });
  await expect(row.getByText("Code not yet on the sidewall")).toBeVisible();
  await Promise.all([
    posted(page, /^\/api\/tyres\/[^/]+\/code-marked$/),
    row.getByRole("button", { name: "Record as marked" }).click(),
  ]);
  await expect(page.getByRole("status")).toHaveText(`Code ${displayCode} recorded as marked.`);
  await expect(page.getByRole("row", { name: new RegExp(displayCode) })).toHaveCount(0);
});
