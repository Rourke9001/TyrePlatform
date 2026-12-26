import { test, type Browser, type Page } from "@playwright/test";

const ORG_ADMIN = "96b10943-acb4-c3d7-e8cd-3e1fb52e067e";
const TENANT = "33333333-3333-3333-3333-333333333333";

export async function actAs(page: Page, userId: string, tenantId: string): Promise<void> {
  await page.addInitScript(
    ([user, tenant]) => {
      window.localStorage.setItem("tyre.dev.user-id", user);
      window.localStorage.setItem("tyre.dev.tenant-id", tenant);
    },
    [userId, tenantId],
  );
}

export async function actAsOrgAdmin(page: Page): Promise<void> {
  await actAs(page, ORG_ADMIN, TENANT);
}

export async function actAsUser(page: Page, userId: string): Promise<void> {
  await actAs(page, userId, TENANT);
}

export async function openPageAs(browser: Browser, userId: string): Promise<Page> {
  const page = await browser.newPage({ baseURL: test.info().project.use.baseURL });
  await actAsUser(page, userId);
  return page;
}
