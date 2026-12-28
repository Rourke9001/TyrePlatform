import { expect, test } from "@playwright/test";

import { actAsPieter } from "../bac";

test("the dashboard renders the Appendix J figures the suite pins", async ({ page }) => {
  await actAsPieter(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1, name: "Dashboard" })).toBeVisible();

  const hero = page.locator("[data-requirement='FR-DSH-017']");
  await expect(hero.getByText("R16,537.50", { exact: true })).toBeVisible();
  await expect(hero).toContainText("of which 9 audit");
  await expect(hero.getByText(/^Spares: R1,837\.50 from 1 tyre$/)).toBeVisible();

  const open = page.locator("[data-requirement='FR-DSH-003']");
  await expect(open.getByText("19", { exact: true })).toBeVisible();
  await expect(open).toContainText(/(^|\D)11 urgent/, { useInnerText: true });
  await expect(open).toContainText("as inspected");

  const below = page.locator("[data-requirement='FR-DSH-004']");
  await expect(below.getByText("9", { exact: true })).toBeVisible();
  await expect(below).toContainText("today");
});

test("the exceptions list carries the same 19, and 11 of them critical", async ({ page }) => {
  await actAsPieter(page);
  await page.goto("/exceptions");
  await expect(
    page.getByText("19 exceptions, critical first, then longest open, as inspected", {
      exact: true,
    }),
  ).toBeVisible();
  const rows = page.getByRole("table", { name: "Exceptions" }).getByRole("row");
  await expect(rows).toHaveCount(20);

  await page.goto("/exceptions?severity=CRITICAL");
  await expect(
    page.getByText("11 exceptions, longest open first, as inspected", { exact: true }),
  ).toBeVisible();
});

test("the at-risk list carries the nine running tyres and the spare", async ({ page }) => {
  await actAsPieter(page);
  await page.goto("/at-risk");
  const rows = page
    .getByRole("table", { name: "Tyres at or below the removal threshold" })
    .getByRole("row");
  await expect(rows).toHaveCount(11);
  const running = page.getByRole("article", { name: "Running" });
  await expect(running).toContainText("R16,537.50");
  await expect(running).toContainText(/(^|\D)9 tyres/, { useInnerText: true });
  await expect(page.getByRole("article", { name: "Spares" })).toContainText("R1,837.50");
});
