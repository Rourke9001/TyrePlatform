import { expect, test, type Page } from "@playwright/test";

import {
  captureAll,
  capturePosition,
  done,
  expectWhollyInViewport,
  startInspection,
  submit,
  GLOVE_PX,
} from "./captureSteps";
import { scrollTo, scrollTop } from "./menu";
import { FIRST_DRIVER, lapseSession, storedUser, stubIdentityProvider, type IdpStub } from "./idp";
import {
  apiGet,
  configFor,
  createUnit,
  nominateSandboxDriver,
  type AxleConfiguration,
  uniqueRunSuffix,
} from "./sandbox";

test.describe.configure({ mode: "default" });

const RUN = uniqueRunSuffix();
const OTHER_DRIVER = "e2e-oid-b";
const SIGNED_IN_AS = "Sandbox Driver · Driver";
let stub: IdpStub;

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("tyre.dev.auth", "bearer"));
  stub = await stubIdentityProvider(page);
});

test.afterEach(() => {
  expect(stub.withoutBearer, "an /api call went out with no bearer").toEqual([]);
  expect(stub.withDevHeaders, "a bearer call also carried dev actor headers").toEqual([]);
});

interface DriverUnit {
  id: string;
  taskId: string;
}

async function unitForDriver(page: Page, label: string): Promise<DriverUnit> {
  const configs = (await apiGet(page, "/api/axle-configurations")) as AxleConfiguration[];
  const id = await createUnit(page, `AU${label}-${RUN}`, "HORSE", configFor(configs, "HORSE_6X4"));
  const task = await nominateSandboxDriver(page, id);
  return { id, taskId: task.id };
}

async function signIn(page: Page) {
  await page.getByRole("button", { name: "Email me a sign-in code" }).click();
  await expect(page.getByText(SIGNED_IN_AS)).toBeVisible();
}

const WALK_TIMEOUT_MS = 120_000;
const LONGEST_BACKOFF_MS = 30 * 60_000;

const outboxBand = (page: Page) => page.getByRole("region", { name: "Saved on this phone" });

async function submitAndHoldOn401(page: Page, unit: DriverUnit) {
  await startInspection(page, { vehicleId: unit.id, taskId: unit.taskId });
  await captureAll(page);
  const before = await storedUser(page);
  stub.refuseSubmits = true;
  await submit(page);
  await expect(done(page)).toContainText("Sign in to send it.");
  // The refusal also renews the user in the background. Wait for it, or it can
  // store the user again after lapseSession.
  await expect.poll(() => storedUser(page)).not.toBe(before);
}

async function postponeHeldEntries(page: Page): Promise<number> {
  return page.evaluate(async (ms) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open("tyre-capture");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(new Error("tyre-capture did not open"));
    });
    try {
      return await new Promise<number>((resolve, reject) => {
        let moved = 0;
        const tx = db.transaction("outbox", "readwrite");
        const cursor = tx.objectStore("outbox").openCursor();
        cursor.onsuccess = () => {
          const row = cursor.result;
          if (row === null) return;
          row.update({ ...(row.value as object), nextAttemptAt: Date.now() + ms });
          moved += 1;
          row.continue();
        };
        tx.oncomplete = () => resolve(moved);
        tx.onerror = () => reject(new Error("the outbox write failed"));
        tx.onabort = () => reject(new Error("the outbox write aborted"));
      });
    } finally {
      db.close();
    }
  }, LONGEST_BACKOFF_MS);
}

test("signed out, the app shows the sign-in screen and asks for a code with PKCE", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await page.getByRole("button", { name: "Email me a sign-in code" }).click();
  await expect.poll(() => stub.authorizeUrls.length).toBeGreaterThan(0);

  const url = stub.authorizeUrls[0];
  expect(url.searchParams.get("client_id")).toBe("e2e-pwa");
  expect(url.searchParams.get("redirect_uri")).toBe("http://localhost:5173/");
  expect(url.searchParams.get("scope")).toBe(
    "openid profile offline_access api://e2e-api/access_as_user",
  );
  expect(url.searchParams.get("code_challenge_method")).toBe("S256");
  expect(url.searchParams.get("code_challenge")).toBeTruthy();
});

test("the callback completes and /api/me carries the bearer", async ({ page }) => {
  await page.goto("/");
  await signIn(page);
  expect(new URL(page.url()).searchParams.has("code")).toBe(false);
  expect(stub.bearerCalls).toContainEqual({ method: "GET", path: "/api/me", oid: FIRST_DRIVER });
});

test("a sign-in started from a capture returns there with the draft restored", async ({ page }) => {
  const unit = await unitForDriver(page, "R");
  await page.goto("/");
  await signIn(page);
  await startInspection(page, { vehicleId: unit.id, taskId: unit.taskId });
  await page.locator("[data-position-id]").first().click();
  await capturePosition(page);
  const progress = page.getByRole("heading", { name: /^1 of \d+ done/ });
  await expect(progress).toBeVisible();

  await lapseSession(page);
  await page.reload();
  await signIn(page);

  await expect(page).toHaveURL(new RegExp(`/capture/${unit.id}\\?taskId=${unit.taskId}$`));
  await expect(progress).toBeVisible();
});

test("an error callback says the sign-in did not finish", async ({ page }) => {
  stub.failNextAuthorize = true;
  await page.goto("/");
  await page.getByRole("button", { name: "Email me a sign-in code" }).click();
  await expect(page.getByText("Sign-in did not finish. Try again.")).toBeVisible();
});

test("a submit refused with 401 is held, asks for a sign-in, and sends after it", async ({
  page,
}) => {
  test.setTimeout(WALK_TIMEOUT_MS);
  const unit = await unitForDriver(page, "H");
  await page.goto("/");
  await signIn(page);
  await submitAndHoldOn401(page, unit);
  await expect(page.getByText("Sign in to send 1 inspection")).toBeVisible();
  expect(await postponeHeldEntries(page)).toBe(1);

  stub.refuseSubmits = false;
  await lapseSession(page);
  const accepted = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" && new URL(r.url()).pathname === "/api/inspections" && r.ok(),
  );
  await outboxBand(page).getByRole("button", { name: "Sign in" }).click();
  await accepted;
});

test("a sign-in by another driver while an entry is held is undone, and the entry stays", async ({
  page,
}) => {
  test.setTimeout(WALK_TIMEOUT_MS);
  const unit = await unitForDriver(page, "U");
  await page.goto("/");
  await signIn(page);
  await submitAndHoldOn401(page, unit);

  await lapseSession(page);
  stub.refuseSubmits = false;
  stub.nextTokenOid = OTHER_DRIVER;
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(page.getByText(/1 inspection waiting to send/)).toBeVisible();
  await expect(page.getByText(/waiting to send/)).toHaveCount(1);
  await page.getByRole("button", { name: "Email me a sign-in code" }).click();

  await expect.poll(() => stub.endSessionUrls.length).toBe(1);
  await expect(
    page.getByRole("alert").filter({ hasText: /captured by another driver/ }),
  ).toBeVisible();
  await expect(page.getByText(/1 inspection waiting to send/)).toBeVisible();
  expect(
    stub.bearerCalls.filter((call) => call.oid === OTHER_DRIVER),
    "the other driver's token reached the API, by a submit or any other call",
  ).toEqual([]);
});

test("sign-out is refused while an entry is held, and goes ahead once the outbox is empty", async ({
  page,
}) => {
  test.setTimeout(WALK_TIMEOUT_MS);
  const unit = await unitForDriver(page, "S");
  await page.goto("/");
  await signIn(page);
  await submitAndHoldOn401(page, unit);

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("status").filter({ hasText: /still on this phone/ })).toBeVisible();
  expect(stub.endSessionUrls).toHaveLength(0);

  stub.refuseSubmits = false;
  await page.getByRole("button", { name: /sync now/i }).click();
  await expect(page.getByText(/waiting to send/)).toBeHidden();
  expect(stub.endSessionUrls).toHaveLength(0);

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect.poll(() => stub.endSessionUrls.length).toBe(1);
  expect(stub.endSessionUrls[0].searchParams.get("id_token_hint")).toBeTruthy();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  expect(
    await page.evaluate(() =>
      Object.keys(window.localStorage).filter(
        (k) => k.startsWith("oidc.user:") || k.startsWith("tyre.auth."),
      ),
    ),
  ).toEqual([]);
});

test("the sign-out refusal shows Go to it and Sign out on screen, apart, at phone width", async ({
  page,
}) => {
  test.setTimeout(WALK_TIMEOUT_MS);
  const unit = await unitForDriver(page, "G");
  await page.goto("/");
  await signIn(page);
  await startInspection(page, { vehicleId: unit.id, taskId: unit.taskId });
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: /still open on this phone/ }),
  ).toBeVisible();

  const out = await expectWhollyInViewport(
    page,
    page.getByRole("button", { name: "Sign out" }),
    "Sign out",
  );
  const go = await expectWhollyInViewport(
    page,
    page.getByRole("link", { name: "Go to it" }),
    "Go to it",
  );
  const apart =
    go.x >= out.x + out.width ||
    out.x >= go.x + go.width ||
    go.y >= out.y + out.height ||
    out.y >= go.y + go.height;
  expect(apart, "Go to it and Sign out overlap").toBe(true);
});

test("focus on Sign out in the driver's bar leaves the page where it is", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 300 });
  await page.goto("/");
  await signIn(page);
  const button = page.getByRole("banner").getByRole("button", { name: "Sign out" });
  await expect(button).toBeVisible();
  await scrollTo(page, 50);
  await button.focus();
  await expect(button).toBeFocused();
  expect(await scrollTop(page)).toBe(50);
});

test("the sign-in controls are at least 56px tall at a 390px viewport", async ({ page }) => {
  test.setTimeout(WALK_TIMEOUT_MS);
  await page.setViewportSize({ width: 390, height: 844 });
  const unit = await unitForDriver(page, "V");
  await page.goto("/");
  const signInButton = page.getByRole("button", { name: "Email me a sign-in code" });
  await expect(signInButton).toBeVisible();
  expect((await signInButton.boundingBox())?.height).toBeGreaterThanOrEqual(GLOVE_PX);

  await signIn(page);
  await submitAndHoldOn401(page, unit);
  await expect(page.getByText("Sign in to send 1 inspection")).toBeVisible();
  const outboxSignIn = outboxBand(page).getByRole("button", { name: "Sign in" });
  await expect(outboxSignIn).toBeVisible();
  expect((await outboxSignIn.boundingBox())?.height).toBeGreaterThanOrEqual(GLOVE_PX);
});

test("the outbox band does not overflow a 360px viewport with the sign-in failure line showing", async ({
  page,
}) => {
  test.setTimeout(WALK_TIMEOUT_MS);
  await page.setViewportSize({ width: 360, height: 780 });
  const unit = await unitForDriver(page, "N");
  await page.goto("/");
  await signIn(page);
  await submitAndHoldOn401(page, unit);

  await page.route("https://idp.test/.well-known/openid-configuration", (route) => route.abort());
  await page.reload();
  const band = outboxBand(page);
  await band.getByRole("button", { name: "Sign in" }).click();
  await expect(
    band
      .getByRole("alert")
      .filter({ hasText: "Could not start sign-in. Find signal and try again." }),
  ).toBeVisible();
  expect(await band.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
});
