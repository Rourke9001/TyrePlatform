import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test, type Locator, type Page } from "@playwright/test";
import { loadEnv } from "vite";

import config from "../playwright.production.config";
import { stubIdentityProvider, type IdpSettings } from "./idp";
import { TEST_API_ORIGIN, stubProductionApi } from "./productionApi";

const webOrigin = new URL(config.use?.baseURL ?? "").origin;
const env = loadEnv("production", resolve(dirname(fileURLToPath(import.meta.url)), ".."), "VITE_");
const PROD: IdpSettings = {
  authority: env.VITE_AUTH_AUTHORITY ?? "",
  clientId: env.VITE_AUTH_CLIENT_ID ?? "",
  apiScope: env.VITE_AUTH_API_SCOPE ?? "",
  webOrigin,
};
const CIAM_ORIGIN = new URL(PROD.authority).origin;
const UNLISTED_API_ORIGIN = "https://api-unlisted.test";

let violations: string[];

test.beforeEach(async ({ page }) => {
  violations = [];
  await page.exposeFunction("cspViolation", (v: string) => {
    violations.push(v);
  });
  await page.addInitScript(() => {
    document.addEventListener(
      "securitypolicyviolation",
      (e) => {
        void (window as unknown as { cspViolation(v: string): Promise<void> }).cspViolation(
          `${e.effectiveDirective} ${e.blockedURI}`,
        );
      },
      true,
    );
  });
});

function isWebConfig(url: URL): boolean {
  return url.origin === webOrigin && url.pathname === "/config.json";
}

async function expectCspListenerCatchesBlockedFetch(page: Page) {
  await page.route("https://csp-control.test/", (route) =>
    route.fulfill({ status: 200, body: "ok" }),
  );
  await page.evaluate(() => fetch("https://csp-control.test/").catch(() => undefined));
  await expect.poll(() => violations.some((v) => v.includes("csp-control.test"))).toBe(true);
  violations = [];
}

test("the production bundle runs under its CSP, signed in, with a list filtered", async ({
  page,
}) => {
  await stubIdentityProvider(page, PROD, { swapBearerForDevHeaders: false });
  const api = await stubProductionApi(page, TEST_API_ORIGIN, webOrigin);
  let configRequests = 0;
  page.on("request", (r) => {
    if (isWebConfig(new URL(r.url()))) configRequests++;
  });

  const response = await page.goto("/");
  expect(response?.headers()["content-security-policy"]).toContain(
    `connect-src 'self' ${TEST_API_ORIGIN} ${CIAM_ORIGIN}`,
  );

  await expectCspListenerCatchesBlockedFetch(page);

  await page.getByRole("button", { name: "Email me a sign-in code" }).click();
  await expect(page.getByText("Production Check · Controller")).toBeVisible();

  configRequests = 0;
  await page.goto("/exceptions");
  await expect(page.getByRole("heading", { name: "Exceptions", exact: true })).toBeVisible();
  expect(configRequests, "the app reads config.json once, from the preload in the page").toBe(1);
  await page.getByRole("combobox", { name: "Severity" }).selectOption({ label: "Critical" });
  await expect(page).toHaveURL(/severity=CRITICAL/);

  expect(api.calls).toContainEqual({ method: "GET", path: "/api/me", bearer: true });
  expect(violations).toEqual([]);
});

test("a driver's capture runs under its CSP, from the task list to a reading", async ({ page }) => {
  await stubIdentityProvider(page, PROD, { swapBearerForDevHeaders: false });
  const api = await stubProductionApi(page, TEST_API_ORIGIN, webOrigin, "driver");

  await page.goto("/");
  await page.getByRole("button", { name: "Email me a sign-in code" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: /^(Morning|Afternoon|Evening)\b/ }),
  ).toBeVisible();
  await page.getByRole("link", { name: /^PC-T1, due / }).click();
  await page.getByRole("button", { name: "Start inspection" }).click();
  await expect(page.getByRole("heading", { name: "0 of 2 done" })).toBeVisible();
  await page.locator("[data-position-id]").first().click();
  await page.getByRole("button", { name: "1", exact: true }).click();
  await expect(page.getByLabel("Tread reading 1 of 3")).toContainText("1");

  expect(
    api.calls
      .filter((c) => c.method === "GET" && c.path.startsWith("/api/capture/vehicles/"))
      .map((c) => c.bearer),
  ).toEqual([true]);
  expect(violations).toEqual([]);
});

async function refuseAsStopped(page: Page, address: string): Promise<Locator> {
  await stubIdentityProvider(page, PROD, { swapBearerForDevHeaders: false });
  await stubProductionApi(page, TEST_API_ORIGIN, webOrigin, "admin");
  await page.route(`${TEST_API_ORIGIN}/api/users`, (route) =>
    route.request().method() === "POST"
      ? route.fulfill({
          status: 409,
          headers: { "Access-Control-Allow-Origin": webOrigin },
          json: {
            code: "email_inactive",
            message: "This address belongs to somebody whose access was stopped.",
          },
        })
      : route.fallback(),
  );

  await page.goto("/");
  await page.getByRole("button", { name: "Email me a sign-in code" }).click();
  await expect(page.getByText("Production Check · Organisation admin")).toBeAttached();
  await page.goto("/admin/users/new");
  await page.getByLabel("Email address").fill(address);
  await page.getByLabel("Name", { exact: true }).fill("Lerato Dube-Smit");
  await page.getByRole("button", { name: "Add user" }).click();

  const bringBack = page.getByRole("button", { name: `Bring ${address} back` });
  await expect(bringBack).toBeVisible();
  return bringBack;
}

for (const [width, height] of [
  [390, 844],
  [1280, 800],
]) {
  test(`the button that brings somebody back is in view as soon as it is offered, ${width} by ${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    const bringBack = await refuseAsStopped(page, "lerato.dube@example.invalid");
    await expect(bringBack).toBeInViewport({ ratio: 1 });
  });
}

test("Add user keeps the keyboard focus while it saves and after the answer", async ({ page }) => {
  const bringBack = await refuseAsStopped(page, "lerato.dube@example.invalid");
  let answer!: () => void;
  const held = new Promise<void>((resolve) => (answer = resolve));
  await page.route(`${TEST_API_ORIGIN}/api/users`, async (route) => {
    await held;
    await route.fallback();
  });
  const pressed = page.getByRole("button", { name: /^Add/ });

  await pressed.press("Enter");
  await expect(pressed).toHaveText("Adding…");
  await expect(pressed).toBeFocused();
  answer();
  await expect(bringBack).toBeVisible();
  await expect(pressed).toHaveText("Add user");
  await expect(pressed).toBeFocused();
});

test("a long address makes no sideways scroll at 360 px in the button that brings somebody back", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 780 });
  const bringBack = await refuseAsStopped(page, `${"a".repeat(60)}@${"b".repeat(60)}.invalid`);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  expect(await bringBack.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test("an API origin the CSP does not list is blocked", async ({ page }) => {
  await stubIdentityProvider(page, PROD, { swapBearerForDevHeaders: false });
  await page.route(isWebConfig, (route) =>
    route.fulfill({ json: { apiOrigin: UNLISTED_API_ORIGIN } }),
  );
  const unlisted = await stubProductionApi(page, UNLISTED_API_ORIGIN, webOrigin);

  await page.goto("/");
  await page.getByRole("button", { name: "Email me a sign-in code" }).click();
  await expect
    .poll(() =>
      violations.some((v) => v.startsWith("connect-src ") && v.includes("api-unlisted.test")),
    )
    .toBe(true);
  expect(unlisted.calls).toEqual([]);
});

test("a production bundle without config.json says so, calls no API and keeps its target size", async ({
  page,
}) => {
  await stubIdentityProvider(page, PROD, { swapBearerForDevHeaders: false });
  const api = await stubProductionApi(page, TEST_API_ORIGIN, webOrigin);
  await page.route(isWebConfig, (route) => route.fulfill({ status: 404, body: "" }));
  const webApi: string[] = [];
  await page.route(
    (url) => url.origin === webOrigin && url.pathname.startsWith("/api/"),
    (route) => {
      webApi.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
      return route.fulfill({ status: 500, body: "" });
    },
  );

  await page.goto("/");
  await expect(page.getByRole("alert")).toContainText("The app could not load its settings.");
  expect(api.calls).toEqual([]);
  expect(webApi).toEqual([]);
  const box = await page.getByRole("button", { name: "Try again" }).boundingBox();
  expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  expect(violations).toEqual([]);
});

test("the web-app manifest and every icon are served as files, not as the app", async ({
  page,
  request,
}) => {
  const html = await (await request.get("/")).text();
  const hrefs = await page.evaluate((text) => {
    const doc = new DOMParser().parseFromString(text, "text/html");
    return {
      manifest: doc.querySelector('link[rel="manifest"]')?.getAttribute("href") ?? null,
      touch: doc.querySelector('link[rel="apple-touch-icon"]')?.getAttribute("href") ?? null,
    };
  }, html);
  expect(hrefs.manifest).not.toBeNull();
  expect(hrefs.touch).not.toBeNull();

  const res = await request.get(hrefs.manifest ?? "");
  expect(res.status()).toBe(200);
  const manifest = JSON.parse(await res.text()) as { icons: { src: string }[] };

  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (const src of [...manifest.icons.map((i) => i.src), hrefs.touch ?? ""]) {
    const icon = await request.get(src);
    expect(icon.status(), src).toBe(200);
    expect(icon.headers()["content-type"], src).toBe("image/png");
    expect([...(await icon.body()).subarray(0, 8)], src).toEqual(signature);
  }
});

test("an image from a blob: URL renders under the CSP, and an unlisted image origin is blocked", async ({
  page,
}) => {
  await stubIdentityProvider(page, PROD, { swapBearerForDevHeaders: false });
  await stubProductionApi(page, TEST_API_ORIGIN, webOrigin);
  const validOnePixelPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
    "base64",
  );
  await page.route("https://img-unlisted.test/x.png", (route) =>
    route.fulfill({ status: 200, contentType: "image/png", body: validOnePixelPng }),
  );
  await page.goto("/");

  const width = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 2;
    canvas.height = 2;
    canvas.getContext("2d")?.fillRect(0, 0, 2, 2);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg"));
    if (blob === null) return -1;
    const img = new Image();
    const loaded = new Promise<number>((resolve) => {
      img.onload = () => resolve(img.naturalWidth);
      img.onerror = () => resolve(0);
    });
    img.src = URL.createObjectURL(blob);
    return loaded;
  });
  expect(width).toBeGreaterThan(0);
  expect(violations).toEqual([]);

  await page.evaluate(() => {
    const img = new Image();
    img.src = "https://img-unlisted.test/x.png";
    document.body.append(img);
  });
  await expect
    .poll(() => violations.some((v) => v.startsWith("img-src ") && v.includes("img-unlisted.test")))
    .toBe(true);
});
