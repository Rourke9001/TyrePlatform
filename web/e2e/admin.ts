import { test, type Browser, type Page } from "@playwright/test";

import { SANDBOX_TENANT } from "./sandbox";

const SANDBOX_ORG_ADMIN = "96b10943-acb4-c3d7-e8cd-3e1fb52e067e";

export async function actAs(page: Page, userId: string, tenantId: string): Promise<void> {
  await page.addInitScript(
    ([user, tenant]) => {
      window.localStorage.setItem("tyre.dev.user-id", user);
      window.localStorage.setItem("tyre.dev.tenant-id", tenant);
    },
    [userId, tenantId],
  );
}

export async function actAsSandboxOrgAdmin(page: Page): Promise<void> {
  await actAs(page, SANDBOX_ORG_ADMIN, SANDBOX_TENANT);
}

export async function actAsSandboxUser(page: Page, userId: string): Promise<void> {
  await actAs(page, userId, SANDBOX_TENANT);
}

export async function openPageAsSandboxUser(browser: Browser, userId: string): Promise<Page> {
  const page = await browser.newPage({ baseURL: test.info().project.use.baseURL });
  await actAsSandboxUser(page, userId);
  return page;
}
