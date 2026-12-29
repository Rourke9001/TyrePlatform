import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import { loadEnv } from "vite";

import config from "../playwright.production.config";
import { stubIdentityProvider, type IdpSettings } from "./idp";
import { TEST_API_ORIGIN, stubProductionApi } from "./productionApi";
import { throughAServer } from "./serverThatHangs";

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

const isPart = (kind: "js" | "css", name: string) => (url: URL) =>
  url.origin === webOrigin &&
  url.pathname.startsWith(`/assets/${name}-`) &&
  url.pathname.endsWith(kind);

const entryScript = isPart("js", "index");
const entryStyles = isPart("css", "index");
const everyEngine = { tag: "@every-engine" };
const TAKING_LONG = "Tyre Track is taking long to load. Check your connection, then try again.";

const firstPaintOf = (page: Page) =>
  page.evaluate(() => performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? null);

for (const [name, part, answer] of [
  ["its stylesheet never answers", entryStyles, () => undefined],
  ["its stylesheet is not there", entryStyles, (route: Route) => route.fulfill({ status: 404 })],
  ["its script is cut off", entryScript, (route: Route) => route.abort("connectionreset")],
] as const) {
  test(`the first download says so when ${name}`, everyEngine, async ({ page }) => {
    await stubIdentityProvider(page, PROD, { swapBearerForDevHeaders: false });
    await stubProductionApi(page, TEST_API_ORIGIN, webOrigin);
    let broken = true;
    await page.route(part, (route) => (broken ? answer(route) : route.fallback()));
    await page.emulateMedia({ reducedMotion: "reduce" });

    await page.goto("/", { waitUntil: "commit" });
    await expect.poll(() => firstPaintOf(page), { timeout: 3_000 }).not.toBeNull();
    expect(await firstPaintOf(page)).toBeLessThan(1_000);
    await expect(page.getByText("Loading.")).toBeVisible();
    const words = page.getByText(TAKING_LONG);
    await page.waitForFunction(() => performance.now() > 8_000);
    await expect(words).toBeHidden();
    await expect(words).toBeVisible({ timeout: 4_000 });

    const tryAgain = page.getByRole("link", { name: "Try again" });
    expect((await tryAgain.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
    broken = false;
    await tryAgain.click();
    await expect(page.getByRole("button", { name: "Email me a sign-in code" })).toBeVisible();
    await expect(words).toHaveCount(0);
    expect(violations).toEqual([]);
  });
}

test("a late stylesheet never leaves the app without its styles", everyEngine, async ({ page }) => {
  await stubIdentityProvider(page, PROD, { swapBearerForDevHeaders: false });
  await stubProductionApi(page, TEST_API_ORIGIN, webOrigin);
  await page.addInitScript(() => {
    const look = () => {
      const styled = Array.from(document.styleSheets).some((one) => one.href?.includes("/assets/"));
      if (!styled && document.querySelector("#root button") !== null) document.title = "BARE";
      if (document.title !== "BARE") requestAnimationFrame(look);
    };
    look();
  });
  await page.route(entryStyles, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    return route.fallback();
  });

  await page.goto("/", { waitUntil: "commit" });
  await expect(page.getByRole("button", { name: "Email me a sign-in code" })).toBeVisible();
  expect(await firstPaintOf(page)).toBeLessThan(1_000);
  await expect(page).not.toHaveTitle("BARE");
});

test("a slow sign-in never offers to load the app again", async ({ page }) => {
  await stubIdentityProvider(page, PROD, { swapBearerForDevHeaders: false });
  await stubProductionApi(page, TEST_API_ORIGIN, webOrigin, "driver");
  const offered: string[] = [];
  await page.exposeFunction("offered", (what: string) => {
    offered.push(what);
  });
  await page.addInitScript(() => {
    const look = () => {
      const words = document.getElementById("slow");
      if (words !== null && getComputedStyle(words).visibility === "visible") {
        void (window as unknown as { offered(what: string): Promise<void> }).offered(
          words.innerText,
        );
      } else requestAnimationFrame(look);
    };
    look();
  });
  await page.goto("/");
  const slowly = (ms: number) => async (route: Route) => {
    await new Promise((resolve) => setTimeout(resolve, ms));
    return route.fallback();
  };
  await page.route(entryScript, slowly(4_000));
  await page.route(`${PROD.authority.replace(/\/$/, "")}/token`, slowly(8_000));

  await page.getByRole("button", { name: "Email me a sign-in code" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: /^(Morning|Afternoon|Evening)\b/ }),
  ).toBeVisible({ timeout: 20_000 });
  expect(await page.evaluate(() => performance.now())).toBeGreaterThan(11_000);
  expect(offered).toEqual([]);
});

async function signInAsAdmin(page: Page): Promise<{ loads: () => number }> {
  await stubIdentityProvider(page, PROD, { swapBearerForDevHeaders: false });
  await stubProductionApi(page, TEST_API_ORIGIN, webOrigin, "admin");
  await page.goto("/");
  await page.getByRole("button", { name: "Email me a sign-in code" }).click();
  await expect(page.getByRole("link", { name: "Fitments" })).toBeVisible();
  let loads = 0;
  page.on("request", (r) => {
    if (r.isNavigationRequest() && r.frame() === page.mainFrame()) loads++;
  });
  return { loads: () => loads };
}

async function holdFitmentsCode(page: Page) {
  let asked = 0;
  let settle: ((how: "comes" | "fails") => void) | null = null;
  const held = new Promise<"comes" | "fails">((resolve) => (settle = resolve));
  await page.route(isPart("js", "FitmentList"), async (route) => {
    if (settle === null) return route.fallback();
    if (++asked > 1) return;
    return (await held) === "comes" ? route.fallback() : route.abort("connectionreset");
  });
  const end = (how: "comes" | "fails") => () => {
    settle?.(how);
    settle = null;
  };
  return { comes: end("comes"), fail: end("fails") };
}

async function failFirst(page: Page, times: number, part: (url: URL) => boolean): Promise<void> {
  let left = times;
  await page.route(part, (route) =>
    left-- > 0 ? route.abort("connectionreset") : route.fallback(),
  );
}

async function openFitmentsAndWaitForItsCode(page: Page): Promise<void> {
  const asked = page.waitForRequest((r) => isPart("js", "FitmentList")(new URL(r.url())));
  await page.getByRole("link", { name: "Fitments" }).click();
  await asked;
}

const fitmentsPage = (page: Page) => page.getByRole("region", { name: "Fitments" });
const fitmentsHeading = (page: Page) => page.getByRole("heading", { level: 1, name: "Fitments" });
const NOT_SHOWN = "This page could not be shown.";

for (const [when, seconds] of [
  ["after the app gave up", "11"],
  ["while the app still waits", "3"],
]) {
  test(`a page's code that fails ${when} never reloads under somebody who went on`, async ({
    page,
  }) => {
    await page.clock.install();
    const { loads } = await signInAsAdmin(page);
    const { fail } = await holdFitmentsCode(page);
    await openFitmentsAndWaitForItsCode(page);
    await page.clock.fastForward("03");
    await page.getByRole("link", { name: "Add a user" }).click();
    await page.getByLabel("Email address").fill("lerato.dube@example.invalid");
    await page.clock.fastForward(seconds);
    const over = page.waitForEvent("requestfailed", (r) =>
      isPart("js", "FitmentList")(new URL(r.url())),
    );
    fail();
    await over;

    await page.clock.runFor(1_000);
    await expect(page.getByLabel("Email address")).toHaveValue("lerato.dube@example.invalid");
    expect(loads()).toBe(0);
    if (seconds === "3") {
      await page.getByRole("link", { name: "Fitments" }).click();
      await expect(fitmentsPage(page)).toBeVisible();
      expect(loads()).toBe(1);
    }
    expect(violations).toEqual([]);
  });
}

test("a page's code that never answers ends in words, and one press gets out", async ({ page }) => {
  await page.clock.install();
  const { loads } = await signInAsAdmin(page);
  let asked = 0;
  await page.route(isPart("js", "FitmentList"), (route) =>
    ++asked === 1 ? undefined : route.fallback(),
  );
  await openFitmentsAndWaitForItsCode(page);
  await expect(fitmentsHeading(page)).toBeVisible();
  await expect(page).toHaveTitle("Fitments, Production Check");
  await page.clock.fastForward("02");
  await expect(page.getByText("Loading.", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Fitments" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await page.clock.fastForward("07");
  await expect(page.getByText(NOT_SHOWN)).toHaveCount(0);
  await page.clock.fastForward("03");
  await expect(page.getByText(NOT_SHOWN)).toBeVisible();
  await page.clock.runFor(4_000);
  await expect(page.getByText(NOT_SHOWN)).toBeVisible();
  expect(loads()).toBe(0);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(fitmentsPage(page)).toBeVisible();
  expect(loads()).toBe(1);
  expect(violations).toEqual([]);
});

test(
  "one press gets out of a page's stylesheet that never answers",
  everyEngine,
  async ({ page }) => {
    await signInAsAdmin(page);
    let hangs = true;
    await page.route(isPart("css", "fleet"), (route) => (hangs ? undefined : route.fallback()));
    await page.getByRole("link", { name: "Fitments" }).click();
    await expect(page.getByText("Loading.", { exact: true })).toBeVisible();
    await expect(page.getByText(NOT_SHOWN)).toBeVisible({ timeout: 12_000 });
    hangs = false;
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(fitmentsPage(page)).toBeVisible();
  },
);

const rigsPage = (page: Page) => page.getByRole("region", { name: "Rigs" });
const rigsHeading = (page: Page) => page.getByRole("heading", { level: 1, name: "Rigs" });
const openRigs = (page: Page) => page.getByRole("link", { name: "Rigs", exact: true }).click();

for (const how of ["is lost", "never answers"] as const) {
  test(
    `a page is not drawn without a stylesheet that ${how} for another page`,
    everyEngine,
    async ({ page }) => {
      await signInAsAdmin(page);
      let works = false;
      await page.route(isPart("css", "fleet"), (route) => {
        if (works) return route.fallback();
        return how === "is lost" ? route.abort("connectionreset") : undefined;
      });
      await page.getByRole("link", { name: "Fitments" }).click();
      if (how === "is lost") await expect(page.getByText(NOT_SHOWN)).toBeVisible();
      await openRigs(page);
      await expect(rigsHeading(page)).toBeVisible();
      await expect(page.getByText(NOT_SHOWN)).toBeVisible({ timeout: 12_000 });
      await expect(rigsPage(page)).toHaveCount(0);
      works = true;
      await page.getByRole("button", { name: "Try again" }).click();
      await expect(rigsPage(page)).toBeVisible();
    },
  );
}

test(
  "a page waits for a slow stylesheet that another page asked for",
  everyEngine,
  async ({ page }) => {
    const { loads } = await signInAsAdmin(page);
    let come = (): void => undefined;
    const held = new Promise<void>((resolve) => (come = resolve));
    await page.route(isPart("css", "fleet"), async (route) => {
      await held;
      return route.fallback();
    });
    await page.getByRole("link", { name: "Fitments" }).click();
    await openRigs(page);
    await expect(page.getByText("Loading.", { exact: true })).toBeVisible();
    await expect(rigsPage(page)).toHaveCount(0);
    come();
    await expect(rigsPage(page)).toBeVisible();
    expect(loads()).toBe(0);
  },
);

for (const [seconds, presses] of [
  [12, 0],
  [30, 2],
]) {
  test(`a page whose code takes ${seconds} seconds opens by itself, after ${presses} presses`, async ({
    page,
  }) => {
    await page.clock.install();
    const { loads } = await signInAsAdmin(page);
    const { comes } = await holdFitmentsCode(page);
    await openFitmentsAndWaitForItsCode(page);
    await page.clock.runFor(10_500);
    await expect(page.getByText(NOT_SHOWN)).toBeVisible();
    const tryAgain = page.getByRole("button", { name: "Try again" });
    for (let pressed = 0; pressed < presses; pressed++) {
      await tryAgain.press("Enter");
      await expect(tryAgain).toHaveAttribute("aria-busy", "true");
      await page.clock.runFor(10_500);
      await expect(page.getByText("This page still cannot be shown.")).toBeVisible();
    }
    comes();
    await expect(fitmentsPage(page)).toBeVisible();
    if (presses > 0) await expect(fitmentsHeading(page)).toBeFocused();
    expect(loads()).toBe(0);
    expect(violations).toEqual([]);
  });
}

for (const [name, times, part, reloads] of [
  ["whose script fails once opens without a reload", 1, isPart("js", "FitmentList"), 0],
  ["whose script fails twice loads the app once more", 2, isPart("js", "FitmentList"), 1],
  ["whose stylesheet fails loads the app once more", 1, isPart("css", "fleet"), 1],
] as const) {
  test(`a page ${name}`, async ({ page }) => {
    const { loads } = await signInAsAdmin(page);
    await failFirst(page, times, part);
    await page.getByRole("link", { name: "Fitments" }).click();
    await expect(fitmentsPage(page)).toBeVisible();
    expect(loads()).toBe(reloads);
  });
}

test("a page that was never opened says that there is no signal, and never loads the app into the browser's own error page", async ({
  page,
  context,
}) => {
  const { loads } = await signInAsAdmin(page);
  await context.setOffline(true);
  await page.getByRole("link", { name: "Fitments" }).click();
  const said = page.getByText("You have no signal, so this page could not be shown.");
  await expect(said).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(said).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByText("This page still cannot be shown.")).toBeVisible();
  expect(loads()).toBe(0);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(fitmentsPage(page)).toBeVisible();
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

test(
  "one press opens the app when its settings never answered before",
  everyEngine,
  async ({ page }) => {
    let hangs = true;
    const settingsHang = (path: string) => hangs && path === "/config.json";
    await throughAServer(webOrigin, settingsHang, async (origin) => {
      await page.goto(`${origin}/`, { waitUntil: "commit" });
      const tryAgain = page.getByRole("button", { name: "Try again" });
      await expect(tryAgain).toBeVisible({ timeout: 15_000 });
      await tryAgain.click();
      await expect(tryAgain).toHaveCount(0);
      await expect(tryAgain).toBeVisible({ timeout: 15_000 });
      hangs = false;
      await tryAgain.click();
      await expect(page.getByRole("button", { name: "Email me a sign-in code" })).toBeVisible();
    });
  },
);

test("a text field that Tab reaches stands whole in the window", everyEngine, async ({ page }) => {
  await signInAsAdmin(page);
  await page.setViewportSize({ width: 390, height: 420 });
  await page.goto("/admin/users/new");
  const last = page.getByLabel("Staff number");
  await expect(last).toBeVisible();
  const hidden = () =>
    page.evaluate(() => {
      const field = document.activeElement;
      if (!(field instanceof HTMLInputElement)) return null;
      const { top, bottom } = field.getBoundingClientRect();
      const bar = document.querySelector("header")?.getBoundingClientRect().bottom ?? 0;
      return Math.max(bar - top, bottom - window.innerHeight, 0);
    });
  const seen = new Set<string>();
  for (const key of ["Tab", "Shift+Tab"]) {
    for (let presses = 0; presses < 12; presses++) {
      await page.keyboard.press(key);
      if ((await hidden()) === null) continue;
      seen.add(`${key} ${await page.evaluate(() => document.activeElement?.id ?? "")}`);
      await expect.poll(hidden).toBe(0);
    }
    await last.focus();
  }
  expect(seen.size).toBeGreaterThan(4);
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
