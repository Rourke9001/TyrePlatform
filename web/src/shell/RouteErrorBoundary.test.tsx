import type { ComponentType, ReactNode } from "react";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { onlineManager, QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { MemoryRouter, Route, useNavigate } from "react-router";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { clearDevActorId, setDevActorId } from "../api/devTenant";
import { ActorContext } from "../auth/actorContext";
import { CaptureFlow } from "../capture/CaptureFlow";
import {
  captureContextKey,
  draftContextQuery,
  type CaptureContext,
} from "../capture/captureContext";
import { DriverHome } from "../driver/DriverHome";
import { myTasksQuery, myTripQuery } from "../driver/driver.data";
import { clearDraft, db, loadDraft, startDraft } from "../capture/draft";
import { deferred } from "../test/deferred";
import { savePosition } from "../test/draftStore";
import type { OutboxEntry } from "../capture/outbox";
import { readStorageFaults, storageRefused, writeFailed } from "../capture/storageFaults";
import { FreshPageRoutes } from "../routes";
import {
  captureContext,
  heldInspection,
  requestedUrl,
  respond,
  signedInAs,
  testQueryClient,
} from "../test/fixtures";
import { offTheNetwork } from "../test/withoutSignal";
import { deriveBrandTheme } from "../theme/derive";
import { ThemeContext } from "../theme/themeContext";
import { Chrome } from "./Chrome";
import { mayReloadNow } from "./chunkReload";
import { Page } from "./Page";
import { pageCode } from "./pageCode";
import { RouteErrorBoundary } from "./RouteErrorBoundary";

const reload = vi.fn();

type UnitsCode = () => Promise<ComponentType>;
const serverAnswers = () =>
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve(new Response(""))),
  );
const NO_ANSWER: [string, () => Promise<Response>][] = [
  ["nothing", () => Promise.reject(new TypeError("Failed to fetch"))],
  ["503", () => Promise.resolve(new Response("", { status: 503 }))],
];
const codeFails: UnitsCode = () =>
  Promise.reject(new TypeError("Failed to fetch dynamically imported module"));
const codeNeverComes: UnitsCode = () => new Promise(() => undefined);

function unitsWithout(code: UnitsCode) {
  const Units = pageCode(code, reload);
  return <Route path="/fleet" element={<Units />} />;
}

const branding = { displayName: "Sandbox Fleet", primaryColor: "#1F7A5A", logoUrl: null };
const outbox = () => db.table<OutboxEntry, string>("outbox");

const DRIVER = "oid-driver-1";
const MAY_BE_MISSING =
  "This phone was not saving reliably, so the last readings you entered may be missing. Check each position after you try again.";
const DEGRADED =
  "This phone is not saving reliably. Keep the app open until this inspection has been sent.";

function Boom(): ReactNode {
  throw new Error("render failed");
}

let pageBroken = true;
function FlakyPage(): ReactNode {
  if (pageBroken) throw new Error("render failed");
  return <p>Page resumed</p>;
}

function renderAt(
  path: string | string[],
  routes: ReactNode,
  options: { client?: QueryClient; outside?: ReactNode } = {},
) {
  const onCaughtError = vi.fn();
  render(
    <QueryClientProvider client={options.client ?? testQueryClient()}>
      <ThemeContext value={{ branding, theme: deriveBrandTheme(branding.primaryColor) }}>
        <ActorContext
          value={signedInAs({
            displayName: "Controller",
            capabilities: ["ViewFleet", "ManageAssets"],
          })}
        >
          <MemoryRouter initialEntries={typeof path === "string" ? [path] : path}>
            <Chrome>
              <RouteErrorBoundary reload={reload}>
                <FreshPageRoutes>{routes}</FreshPageRoutes>
              </RouteErrorBoundary>
            </Chrome>
            {options.outside}
          </MemoryRouter>
        </ActorContext>
      </ThemeContext>
    </QueryClientProvider>,
    { onCaughtError },
  );
  return { onCaughtError };
}

beforeEach(async () => {
  pageBroken = true;
  reload.mockClear();
  window.sessionStorage.clear();
  setDevActorId(DRIVER);
  await db.open();
  await clearDraft();
  await outbox().clear();
  await outbox().put(heldInspection("u-1"));
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  clearDevActorId();
  await clearDraft();
  await outbox().clear();
});

const WARNINGS_NOT_A_LIST = { warnings: {} };
const ABSENT_SPARES_NOT_A_LIST = { absentSpares: {} };

const capturePage = () => (
  <Route path="/capture/:vehicleId" element={<CaptureFlow vehicleId="v1" taskId={null} />} />
);

function serveReads(byPath: Record<string, unknown>) {
  const api = vi.fn((input: RequestInfo | URL) => {
    const path = requestedUrl(input).split("?")[0];
    return Object.hasOwn(byPath, path)
      ? Promise.resolve(respond(200, byPath[path]))
      : Promise.reject(new TypeError("Failed to fetch"));
  });
  vi.stubGlobal("fetch", api);
  return api;
}

async function seedDraft(
  options: { driverSubject?: string; startedAt?: string; patch?: Record<string, unknown> } = {},
) {
  await startDraft({
    driverSubject: options.driverSubject ?? DRIVER,
    vehicleId: "v1",
    taskId: null,
    startedAt: options.startedAt ?? new Date().toISOString(),
    fleetNumber: "BAC039SP",
  });
  const patch = options.patch;
  if (patch) await db.drafts.toCollection().modify((row) => void Object.assign(row.draft, patch));
}

async function errorScreen(): Promise<HTMLElement> {
  const lead = await screen.findByText(/^This page (could not|still cannot) be shown.$/);
  const shown = lead.closest<HTMLElement>('[role="alert"]');
  if (shown === null) throw new Error("the lead is not announced");
  return shown;
}
async function tryAgain(user: UserEvent) {
  await user.click(await screen.findByRole("button", { name: "Try again" }));
}

async function expectShellMounted() {
  expect(screen.getByRole("link", { name: "Units" })).toBeInTheDocument();
  expect(await screen.findByText("1 inspection waiting to send")).toBeInTheDocument();
}

describe("RouteErrorBoundary", () => {
  it("shows the message in the shell when a page throws while rendering", async () => {
    const { onCaughtError } = renderAt("/fleet", <Route path="/fleet" element={<Boom />} />);

    expect(await screen.findByRole("alert")).toHaveTextContent("This page could not be shown.");
    await expectShellMounted();
    expect(onCaughtError).toHaveBeenCalledTimes(1);
  });

  it("shows the message in the shell when a lazy page's chunk fails to load", async () => {
    mayReloadNow();
    renderAt("/fleet", unitsWithout(codeFails));

    expect(await screen.findByRole("alert")).toHaveTextContent("This page could not be shown.");
    await expectShellMounted();
  });

  it("announces the words and not the buttons beside them", async () => {
    renderAt("/fleet", <Route path="/fleet" element={<Boom />} />);

    const announced = await errorScreen();
    expect(announced).not.toContainElement(screen.getByRole("button", { name: "Try again" }));
  });

  it("reloads the page from its button off the driver's routes", async () => {
    serverAnswers();
    renderAt("/fleet", <Route path="/fleet" element={<Boom />} />);

    await userEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });

  it.each([
    ["/capture/v-1", "/capture/:vehicleId"],
    ["/my", "/my"],
    ["/my/", "/my"],
    ["/MY", "/my"],
    ["/Capture/v-1", "/capture/:vehicleId"],
    ["/%6Dy", "/my"],
  ])("tries again in place on %s, without a reload", async (path, pattern) => {
    pageBroken = true;
    renderAt(path, <Route path={pattern} element={<FlakyPage />} />);
    await screen.findByRole("alert");

    pageBroken = false;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("Page resumed")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });

  it("clears when the user picks another page from the nav", async () => {
    renderAt(
      "/fleet",
      <>
        <Route path="/fleet" element={<Boom />} />
        <Route path="/fleet/tyres" element={<p>Tyre register</p>} />
      </>,
    );
    await screen.findByRole("alert");

    await userEvent.click(screen.getByRole("link", { name: "Tyres" }));

    expect(await screen.findByText("Tyre register")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("tells a driver on the capture route that their readings are kept", async () => {
    renderAt("/capture/v-1", <Route path="/capture/:vehicleId" element={<Boom />} />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Readings already entered are kept on this phone.",
    );
  });

  it("says nothing about readings off the capture route", async () => {
    renderAt("/fleet", <Route path="/fleet" element={<Boom />} />);

    expect(await screen.findByRole("alert")).not.toHaveTextContent("Readings");
  });
});

const NO_SIGNAL = "You have no signal, so this page could not be shown.";

describe("a page whose code does not come", () => {
  afterEach(() => {
    vi.useRealTimers();
    onlineManager.setOnline(true);
  });

  it("loads the app again once, and says so when that did not help", async () => {
    serverAnswers();
    renderAt("/fleet", unitsWithout(codeFails));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    cleanup();

    renderAt("/fleet", unitsWithout(codeFails));
    expect(await errorScreen()).toHaveTextContent("This page could not be shown.");
    expect(reload).toHaveBeenCalledTimes(1);
  });

  const UnitsPage = () => <h1>Units</h1>;
  const seconds = (n: number) => act(() => vi.advanceTimersByTimeAsync(n * 1_000));
  const again = () => screen.getByRole("button", { name: "Try again" });
  const byHand = () => userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });

  it("says so after ten seconds, and shows the page by itself when the code comes", async () => {
    vi.useFakeTimers();
    const code = deferred<ComponentType>();
    renderAt(
      "/fleet",
      unitsWithout(() => code.promise),
    );
    await seconds(9);
    expect(screen.getByText("Loading.")).toBeVisible();
    await seconds(1.5);
    expect(screen.getByRole("alert")).toHaveTextContent("This page could not be shown.");
    code.resolve(UnitsPage);
    await seconds(1);
    expect(screen.getByRole("heading", { level: 1, name: "Units" })).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });

  function codeInFiles(answer: () => Promise<Response>) {
    const code = deferred<ComponentType>();
    const link = document.createElement("link");
    link.rel = "modulepreload";
    link.href = "/assets/FitmentList.js";
    onTestFinished(() => link.remove());
    const askedFor = vi.fn<typeof fetch>(answer);
    vi.stubGlobal("fetch", askedFor);
    const asks = () =>
      askedFor.mock.calls.filter(([input]) => requestedUrl(input).endsWith("FitmentList.js"));
    const page = unitsWithout(() => {
      document.head.append(link);
      return code.promise;
    });
    return { code, page, asks };
  }

  it("one press gets out of a request that hangs: it asks anew, then loads the app", async () => {
    vi.useFakeTimers();
    const user = byHand();
    const { page, asks } = codeInFiles(() => Promise.resolve(new Response("")));
    renderAt("/fleet", page);
    await seconds(11);
    expect(asks()).toHaveLength(0);
    await user.click(again());
    await seconds(0.1);
    expect(asks()).toHaveLength(1);
    expect(asks()[0][1]).toEqual({ cache: "reload" });
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("presses never throw away code that is still coming", async () => {
    vi.useFakeTimers();
    const user = byHand();
    const { code, page } = codeInFiles(() => new Promise(() => undefined));
    renderAt("/fleet", page);
    await seconds(11);
    await user.click(again());
    expect(again()).toHaveAttribute("aria-busy", "true");
    expect(screen.getByRole("alert")).toHaveTextContent("This page could not be shown.");
    await seconds(11);
    expect(screen.getByRole("alert")).toHaveTextContent("This page still cannot be shown.");
    expect(again()).not.toHaveAttribute("aria-busy");
    expect(again()).toHaveFocus();
    await user.click(again());
    code.resolve(UnitsPage);
    await seconds(0.1);
    expect(screen.getByRole("heading", { level: 1, name: "Units" })).toHaveFocus();
    expect(reload).not.toHaveBeenCalled();
  });

  it.each(NO_ANSWER)("does not load the app when the server answers %s", async (_, answer) => {
    vi.useFakeTimers();
    const user = byHand();
    const { code, page } = codeInFiles(answer);
    renderAt("/fleet", page);
    code.reject(new TypeError("Failed to fetch dynamically imported module"));
    await seconds(0.1);
    expect(screen.getByRole("alert")).toHaveTextContent("This page could not be shown.");
    await user.click(again());
    await seconds(0.1);
    expect(screen.getByRole("alert")).toHaveTextContent("This page still cannot be shown.");
    expect(reload).not.toHaveBeenCalled();
  });

  it("a late answer to a press never loads the app under somebody who went on", async () => {
    vi.useFakeTimers();
    const user = byHand();
    const answered = deferred<void>();
    const { page } = codeInFiles(() => answered.promise.then(() => new Response("")));
    renderAt(
      "/fleet",
      <>
        {page}
        <Route path="/fleet/tyres" element={<input aria-label="Tyre code" />} />
      </>,
    );
    await seconds(11);
    await user.click(again());
    await user.click(screen.getByRole("link", { name: "Tyres" }));
    await user.type(screen.getByLabelText("Tyre code"), "T-0412");
    answered.resolve();
    await seconds(1);
    expect(screen.getByLabelText("Tyre code")).toHaveValue("T-0412");
    expect(reload).not.toHaveBeenCalled();
  });

  it("names the page at once, in its heading and in the tab, and has no words for a short wait", async () => {
    vi.useFakeTimers();
    const code = deferred<ComponentType>();
    const Units = pageCode(() => code.promise, reload);
    const user = byHand();
    renderAt(
      "/fleet/tyres",
      <>
        <Route
          path="/fleet"
          element={
            <Page name="Units">
              <Units />
            </Page>
          }
        />
        <Route path="/fleet/tyres" element={<h1>Tyres</h1>} />
      </>,
    );
    await user.click(screen.getByRole("link", { name: "Units" }));
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Units");
    expect(document.title).toBe("Units, Sandbox Fleet");
    await seconds(0.9);
    expect(screen.queryByText("Loading.")).toBeNull();
    await seconds(0.2);
    expect(within(screen.getByRole("main")).getByRole("status")).toHaveTextContent("Loading.");
    code.resolve(UnitsPage);
    await seconds(0);
    expect(screen.queryByText("Loading.")).toBeNull();
  });

  it.each([
    ["the page's heading", UnitsPage, () => screen.getByRole("heading", { level: 1 })],
    [
      "the page, when it has no heading yet",
      () => "Loading units…",
      () => screen.getByRole("main"),
    ],
  ])("leads somebody on the heading of a page on its way to %s", async (_, Units, place) => {
    const code = deferred<ComponentType>();
    renderAt(
      "/fleet",
      unitsWithout(() => code.promise),
    );
    const before = screen.getByRole("heading", { level: 1 });
    before.focus();
    await act(async () => {
      code.resolve(Units);
      await code.promise;
    });
    await waitFor(() => expect(before).not.toBeInTheDocument());
    expect(place()).toHaveFocus();
  });

  it("does not take the focus from the menu when the code of a page comes", async () => {
    const code = deferred<ComponentType>();
    renderAt(
      "/fleet",
      unitsWithout(() => code.promise),
    );
    const link = screen.getByRole("link", { name: "Units" });
    link.focus();
    const before = screen.getByRole("heading", { level: 1 });
    await act(async () => {
      code.resolve(UnitsPage);
      await code.promise;
    });
    await waitFor(() => expect(before).not.toBeInTheDocument());
    expect(link).toHaveFocus();
  });

  it("opens at once for somebody who comes back after the code came late", async () => {
    vi.useFakeTimers();
    const user = byHand();
    const code = deferred<ComponentType>();
    renderAt(
      "/fleet",
      <>
        {unitsWithout(() => code.promise)}
        <Route path="/fleet/tyres" element={<h1>Tyres</h1>} />
      </>,
    );
    await seconds(11);
    await user.click(screen.getByRole("link", { name: "Tyres" }));
    expect(screen.getByRole("heading", { level: 1, name: "Tyres" })).toBeVisible();
    code.resolve(UnitsPage);
    await seconds(1);
    await user.click(screen.getByRole("link", { name: "Units" }));
    expect(screen.getByRole("heading", { level: 1, name: "Units" })).toBeVisible();
    expect(reload).not.toHaveBeenCalled();
  });

  it("does not load the app again when the code fails after the page has said so", async () => {
    vi.useFakeTimers();
    const user = byHand();
    const code = deferred<ComponentType>();
    renderAt(
      "/fleet",
      unitsWithout(() => code.promise),
    );
    await seconds(11);
    code.reject(new TypeError("Failed to fetch dynamically imported module"));
    await seconds(1);
    expect(screen.getByRole("alert")).toHaveTextContent("This page could not be shown.");
    expect(reload).not.toHaveBeenCalled();
    serverAnswers();
    await user.click(again());
    await seconds(0);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("takes the old page away and marks the new one in the menu as soon as it is chosen", async () => {
    renderAt(
      "/fleet/tyres",
      <>
        {unitsWithout(codeNeverComes)}
        <Route path="/fleet/tyres" element={<h1>Tyres</h1>} />
      </>,
    );
    await userEvent.click(screen.getByRole("link", { name: "Units" }));
    expect(screen.queryByRole("heading", { level: 1, name: "Tyres" })).toBeNull();
    expect(await screen.findByText("Loading.", undefined, { timeout: 2_000 })).toBeVisible();
    expect(screen.getByRole("link", { name: "Units" })).toHaveAttribute("aria-current", "page");
  });

  it("does not load the app again for a page that broke while it was drawn", async () => {
    renderAt("/fleet", <Route path="/fleet" element={<Boom />} />);
    await errorScreen();
    expect(reload).not.toHaveBeenCalled();
  });

  it("does not load the app again under somebody who went on to another page", async () => {
    const code = deferred<ComponentType>();
    renderAt(
      "/fleet/tyres",
      <>
        {unitsWithout(() => code.promise)}
        <Route path="/fleet/tyres" element={<input aria-label="Tyre code" />} />
      </>,
    );
    await userEvent.click(screen.getByRole("link", { name: "Units" }));
    await userEvent.click(screen.getByRole("link", { name: "Tyres" }));
    await userEvent.type(await screen.findByLabelText("Tyre code"), "T-0412");
    await act(async () => {
      code.reject(new TypeError("Failed to fetch dynamically imported module"));
      await Promise.allSettled([code.promise]);
    });
    expect(screen.getByLabelText("Tyre code")).toHaveValue("T-0412");
    expect(reload).not.toHaveBeenCalled();
  });

  it("says that there is no signal, and loads the app again only when it is back", async () => {
    onlineManager.setOnline(false);
    renderAt("/fleet", unitsWithout(codeFails));
    expect(await screen.findByRole("alert")).toHaveTextContent(NO_SIGNAL);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByRole("alert")).toHaveTextContent(NO_SIGNAL);
    act(() => onlineManager.setOnline(true));
    serverAnswers();
    expect(await errorScreen()).toHaveTextContent("This page still cannot be shown.");
    expect(reload).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it.each(NO_ANSWER)("draws a broken page again when the server answers %s", async (_, answer) => {
    vi.stubGlobal("fetch", vi.fn(answer));
    renderAt("/fleet", <Route path="/fleet" element={<FlakyPage />} />);
    expect(await errorScreen()).toHaveTextContent("This page could not be shown.");
    pageBroken = false;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Page resumed")).toBeVisible();
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("the capture error screen and the storage faults (TYRE-339)", () => {
  it("says the last readings may be missing after an unsaved write", async () => {
    writeFailed();
    renderAt("/capture/v-1", <Route path="/capture/:vehicleId" element={<Boom />} />);
    const shown = await errorScreen();
    expect(shown).toHaveTextContent(MAY_BE_MISSING);
    expect(shown).not.toHaveTextContent("kept on this phone");
  });

  it("says the same when the phone is also refusing to save", async () => {
    storageRefused();
    writeFailed();
    renderAt("/capture/v-1", <Route path="/capture/:vehicleId" element={<Boom />} />);
    expect(await errorScreen()).toHaveTextContent(MAY_BE_MISSING);
  });

  it("says nothing about readings when the phone refused before any inspection", async () => {
    storageRefused();
    renderAt("/capture/v-1", <Route path="/capture/:vehicleId" element={<Boom />} />);
    expect(await errorScreen()).not.toHaveTextContent(/readings/i);
  });

  it("does not say readings are kept after a failed write, and keeps the banner through Try again", async () => {
    const user = userEvent.setup();
    serveReads({ "/api/capture/vehicles/v1": captureContext() });
    await seedDraft({ patch: WARNINGS_NOT_A_LIST });
    renderAt("/capture/v1", capturePage());
    await user.click(await screen.findByRole("button", { name: /^Position 1,/ }));
    vi.spyOn(db.drafts, "put").mockRejectedValue(new Error("storage blocked"));
    await user.click(screen.getByRole("button", { name: "1" }));
    expect(await screen.findByText(DEGRADED)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("button", { name: /review and submit/i }));

    const shown = await errorScreen();
    expect(shown).toHaveTextContent(MAY_BE_MISSING);
    expect(shown).not.toHaveTextContent("kept on this phone");

    await tryAgain(user);
    expect(await screen.findByText(DEGRADED)).toBeInTheDocument();
  });
});

const readsOf = (api: ReturnType<typeof serveReads>) =>
  api.mock.calls.map(([input]) => requestedUrl(input));

const contextWithoutPositions = {
  ...captureContext(),
  positions: null,
} as unknown as CaptureContext;
const atNow = captureContextKey("v1");
const vehicle = "/api/capture/vehicles/v1";

function clientWithoutPositions(): QueryClient {
  const client = testQueryClient();
  client.setQueryData(atNow, contextWithoutPositions);
  return client;
}

function holdReads() {
  const held = deferred<Response>();
  const api = vi.fn(() => held.promise);
  vi.stubGlobal("fetch", api);
  return {
    api,
    answer: (body: unknown) => held.resolve(respond(200, body)),
    fail: () => held.reject(new TypeError("Failed to fetch")),
  };
}

describe("the second failure in a row (TYRE-340)", () => {
  it("tries again at once on the first failure, and fetches the vehicle before the second", async () => {
    const user = userEvent.setup();
    const api = serveReads({ [vehicle]: captureContext() });
    renderAt("/capture/v1", capturePage(), { client: clientWithoutPositions() });

    const first = await errorScreen();
    expect(first).toHaveTextContent("This page could not be shown.");
    expect(first).not.toHaveTextContent("fetches a fresh copy");
    await tryAgain(user);
    const second = await errorScreen();
    expect(second).toHaveTextContent("This page still cannot be shown.");
    expect(second).toHaveTextContent(
      "Try again fetches a fresh copy first. Find signal if you can.",
    );
    expect(readsOf(api)).toEqual([]);

    await tryAgain(user);

    expect(await screen.findByRole("button", { name: /start inspection/i })).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveFocus();
    expect(readsOf(api)).toEqual([vehicle]);
  });

  it("keeps the copy when the fetch fails, and the page reads it again", async () => {
    const user = userEvent.setup();
    const { api, fail } = holdReads();
    const client = clientWithoutPositions();
    const { onCaughtError } = renderAt("/capture/v1", capturePage(), { client });
    await tryAgain(user);
    await screen.findByText("This page still cannot be shown.");

    await tryAgain(user);
    await screen.findByRole("button", { name: "Trying again…" });
    expect(api).toHaveBeenCalledTimes(1);
    fail();

    expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(onCaughtError).toHaveBeenCalledTimes(3);
    expect(client.getQueryData(atNow)).toBe(contextWithoutPositions);
    expect(await errorScreen()).toHaveTextContent("This page still cannot be shown.");
  });

  it("does not hold the retry without signal", async () => {
    const user = userEvent.setup();
    const api = serveReads({ [vehicle]: captureContext() });
    const { onCaughtError } = renderAt("/capture/v1", capturePage(), {
      client: clientWithoutPositions(),
    });
    await tryAgain(user);
    await screen.findByText("This page still cannot be shown.");
    await offTheNetwork(async () => {
      await tryAgain(user);
      expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
      expect(onCaughtError).toHaveBeenCalledTimes(3);
      expect(readsOf(api)).toEqual([]);
    });
  });

  it("holds Try again busy while the fetch is open, sends no second one, and recovers once when it lands", async () => {
    const user = userEvent.setup();
    const { api, answer } = holdReads();
    const { onCaughtError } = renderAt("/capture/v1", capturePage(), {
      client: clientWithoutPositions(),
    });
    await tryAgain(user);
    await screen.findByText("This page still cannot be shown.");
    await tryAgain(user);

    const busy = await screen.findByRole("button", { name: "Trying again…" });
    expect(busy).toHaveAttribute("aria-disabled", "true");
    await user.click(busy);
    expect(api).toHaveBeenCalledTimes(1);
    answer(captureContext());

    expect(await screen.findByRole("button", { name: /start inspection/i })).toBeInTheDocument();
    expect(onCaughtError).toHaveBeenCalledTimes(2);
  });

  it("lets a navigation during the wait win, so the late fetch remounts nothing", async () => {
    const user = userEvent.setup();
    const { answer } = holdReads();
    const client = clientWithoutPositions();
    renderAt(
      "/capture/v1",
      <>
        {capturePage()}
        <Route path="/fleet/tyres" element={<FlakyPage />} />
      </>,
      { client },
    );
    await tryAgain(user);
    await screen.findByText("This page still cannot be shown.");
    await tryAgain(user);
    await screen.findByRole("button", { name: "Trying again…" });

    await user.click(screen.getByRole("link", { name: "Tyres" }));
    await screen.findByText("This page could not be shown.");
    pageBroken = false;
    answer(captureContext());
    await waitFor(() => expect(client.getQueryData(atNow)).not.toBe(contextWithoutPositions));
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

    expect(screen.getByText("This page could not be shown.")).toBeInTheDocument();
    expect(screen.queryByText("Page resumed")).toBeNull();
  });

  it("fetches a draft's windowed copy that was seeded and never fetched", async () => {
    const user = userEvent.setup();
    const startedAt = new Date(Date.now() - 3_600_000).toISOString();
    await seedDraft({ startedAt });
    const client = testQueryClient();
    const windowed = draftContextQuery(client, "v1", startedAt);
    await client.ensureQueryData({ ...windowed, initialData: contextWithoutPositions });
    expect(client.getQueryState(windowed.queryKey)?.dataUpdateCount).toBe(0);
    const api = serveReads({ [vehicle]: captureContext() });
    renderAt("/capture/v1", capturePage(), { client });
    await tryAgain(user);
    await screen.findByText("This page still cannot be shown.");

    await tryAgain(user);

    expect(await screen.findAllByRole("button", { name: /^Position 1,/ })).not.toHaveLength(0);
    expect(readsOf(api)).toEqual([`${vehicle}?startedAt=${encodeURIComponent(startedAt)}`]);
  });

  it("fetches the task list and the trip again on /my", async () => {
    const user = userEvent.setup();
    const client = testQueryClient();
    client.setQueryData(myTasksQuery().queryKey, []);
    const tripWithoutTrailerList = {
      trip: { motive: { vehicleId: "h1", fleetNumber: "H1" }, trailers: null },
    };
    client.setQueryData(myTripQuery().queryKey, tripWithoutTrailerList);
    const api = serveReads({
      "/api/my/tasks": [],
      "/api/my/trip": { trip: { motive: { vehicleId: "h1", fleetNumber: "H1" }, trailers: [] } },
    });
    const page = (
      <Page name="My inspections" linesAtTop>
        <DriverHome />
      </Page>
    );
    renderAt("/my", <Route path="/my" element={page} />, { client });
    await tryAgain(user);
    await screen.findByText("This page still cannot be shown.");
    expect(readsOf(api)).toEqual([]);

    await tryAgain(user);

    expect(await screen.findByRole("region", { name: "Your trip" })).toHaveTextContent("H1");
    expect(readsOf(api)).toEqual(expect.arrayContaining(["/api/my/tasks", "/api/my/trip"]));
  });
});

const outboxEntry = () => outbox().get("u-1");

describe("the discard on the capture error screen (TYRE-333)", () => {
  it("offers the discard from the second failure, and lands on the start screen with the outbox untouched", async () => {
    const user = userEvent.setup();
    serveReads({ [vehicle]: captureContext() });
    await seedDraft({ patch: ABSENT_SPARES_NOT_A_LIST });
    writeFailed();
    const read = vi.spyOn(db.drafts, "get");
    renderAt("/capture/v1", capturePage());

    await errorScreen();
    expect(screen.queryByRole("button", { name: "Discard this inspection" })).toBeNull();
    await tryAgain(user);
    const trigger = await screen.findByRole("button", { name: "Discard this inspection" });
    expect(read).toHaveBeenCalledTimes(3);
    await user.click(trigger);
    const confirm = screen.getByRole("group", { name: "Discard the inspection of BAC039SP?" });
    expect(confirm).toHaveTextContent("Everything entered for it will be lost.");
    expect(
      within(screen.getByRole("main"))
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Try again", "Keep it", "Discard"]);
    await user.click(within(confirm).getByRole("button", { name: "Discard" }));

    expect(await screen.findByRole("button", { name: /start inspection/i })).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveFocus();
    expect(await loadDraft()).toBeUndefined();
    expect(await outboxEntry()).toBeDefined();
    expect(await outbox().count()).toBe(1);
    expect(readStorageFaults().unsavedWrite).toBe(false);
  });

  it("names what the discard loses when the draft can be counted", async () => {
    const user = userEvent.setup();
    const startedAt = new Date(Date.now() - 3_600_000).toISOString();
    await seedDraft({ startedAt });
    await savePosition({
      positionId: "p1",
      vehicleId: "v1",
      tyreId: "ty1",
      treads: [13, 13, 14],
      pressureKpa: 800,
      pressureTemperature: "COLD",
      damageType: null,
      tyreDiffers: false,
      note: null,
      seconds: 12,
      warnings: [],
    });
    const client = testQueryClient();
    client.setQueryData(captureContextKey("v1", startedAt), contextWithoutPositions);
    renderAt("/capture/v1", capturePage(), { client });
    await tryAgain(user);

    await user.click(await screen.findByRole("button", { name: "Discard this inspection" }));
    expect(
      screen.getByRole("group", { name: "Discard the inspection of BAC039SP?" }),
    ).toHaveTextContent("1 captured position will be lost.");
  });

  it("asks about the inspection, not a vehicle, when the draft holds no fleet number", async () => {
    const user = userEvent.setup();
    const startedAt = new Date(Date.now() - 3_600_000).toISOString();
    await seedDraft({ startedAt, patch: { fleetNumber: null } });
    const client = testQueryClient();
    client.setQueryData(captureContextKey("v1", startedAt), contextWithoutPositions);
    renderAt("/capture/v1", capturePage(), { client });
    await tryAgain(user);

    await user.click(await screen.findByRole("button", { name: "Discard this inspection" }));
    expect(screen.getByRole("group", { name: "Discard this inspection?" })).toBeInTheDocument();
  });

  it.each([
    ["with no draft on the phone", () => Promise.resolve()],
    ["for another driver's draft", () => seedDraft({ driverSubject: "oid-driver-2" })],
  ])("offers no discard %s", async (_, seed) => {
    const user = userEvent.setup();
    await seed();
    const read = vi.spyOn(db.drafts, "get");
    renderAt("/capture/v1", capturePage(), { client: clientWithoutPositions() });
    await tryAgain(user);
    await screen.findByText("This page still cannot be shown.");
    await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
    await act(async () => {
      await Promise.allSettled(read.mock.results.map((r): unknown => r.value));
    });

    expect(screen.queryByRole("button", { name: "Discard this inspection" })).toBeNull();
  });

  it("says so when the discard fails, and keeps the error screen", async () => {
    const user = userEvent.setup();
    serveReads({ [vehicle]: captureContext() });
    await seedDraft({ patch: ABSENT_SPARES_NOT_A_LIST });
    renderAt("/capture/v1", capturePage());
    await tryAgain(user);
    await user.click(await screen.findByRole("button", { name: "Discard this inspection" }));
    vi.spyOn(db.drafts, "delete").mockRejectedValue(new Error("storage blocked"));
    await user.click(screen.getByRole("button", { name: "Discard" }));

    expect(
      await screen.findByText("Could not discard it. This phone is not saving reliably."),
    ).toHaveAttribute("role", "alert");
    const shown = await errorScreen();
    expect(shown).toHaveTextContent("This page still cannot be shown.");
    expect(shown).toHaveTextContent(MAY_BE_MISSING);
    expect(readStorageFaults().unsavedWrite).toBe(true);
  });
});

function FocusingPage(): ReactNode {
  if (pageBroken) throw new Error("render failed");
  return <input aria-label="Odometer" ref={(input) => input?.focus()} />;
}

function HistoryBack() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => void navigate(-1)}>
      Go back
    </button>
  );
}

describe("focus and navigation (TYRE-335)", () => {
  it("moves focus to the main landmark after an in-place Try again", async () => {
    const user = userEvent.setup();
    renderAt("/my", <Route path="/my" element={<FlakyPage />} />);
    await errorScreen();
    pageBroken = false;
    await tryAgain(user);

    await screen.findByText("Page resumed");
    const main = screen.getByRole("main");
    expect(main).toHaveFocus();
    expect(main).toHaveAttribute("tabindex", "-1");
  });

  it("leaves focus where the recovered page put it", async () => {
    const user = userEvent.setup();
    renderAt("/my", <Route path="/my" element={<FocusingPage />} />);
    await errorScreen();
    pageBroken = false;
    await tryAgain(user);

    expect(await screen.findByRole("textbox", { name: "Odometer" })).toHaveFocus();
  });

  it("shows the error in the shell when a working page navigates into a throwing one", async () => {
    renderAt(
      "/fleet/tyres",
      <>
        <Route path="/fleet/tyres" element={<p>Tyre register</p>} />
        <Route path="/fleet" element={<Boom />} />
      </>,
    );
    await screen.findByText("Tyre register");
    await userEvent.click(screen.getByRole("link", { name: "Units" }));

    expect(await errorScreen()).toHaveTextContent("This page could not be shown.");
    await expectShellMounted();
  });

  it("shows the page before the error on a browser back", async () => {
    renderAt(
      ["/fleet/tyres", "/fleet"],
      <>
        <Route path="/fleet/tyres" element={<p>Tyre register</p>} />
        <Route path="/fleet" element={<Boom />} />
      </>,
      { outside: <HistoryBack /> },
    );
    await errorScreen();
    await userEvent.click(screen.getByRole("button", { name: "Go back" }));

    expect(await screen.findByText("Tyre register")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
