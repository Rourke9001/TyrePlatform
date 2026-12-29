import type { Locator, Page } from "@playwright/test";

export const lookAgain = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new Event("visibilitychange")));

export const NOT_TRIED_AGAIN = 409;

export async function everyReadFails(
  page: Page,
  { except = "", status = 500 } = {},
): Promise<void> {
  await page.route(
    ({ pathname }) => pathname.startsWith("/api/") && pathname !== except,
    (route) => route.fulfill({ status, json: {} }),
  );
  await lookAgain(page);
}

export const noticeOf = (place: Page | Locator) =>
  place.getByRole("alert").filter({ hasText: /What you see was read|Not checked\. ?Read/ });
