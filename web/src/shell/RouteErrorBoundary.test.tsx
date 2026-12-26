import { lazy, Suspense, type ReactNode } from "react";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { onlineManager, QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
import type { SubmitPayload } from "../capture/payload";
import { readStorageFaults, storageRefused, writeFailed } from "../capture/storageFaults";
import {
  captureContext,
  requestedUrl,
  respond,
  signedInAs,
  testQueryClient,
} from "../test/fixtures";
import { deriveBrandTheme } from "../theme/derive";
import { ThemeContext } from "../theme/themeContext";
import { Chrome } from "./Chrome";
import { RouteErrorBoundary } from "./RouteErrorBoundary";

const branding = { displayName: "Sandbox Fleet", primaryColor: "#1F7A5A", logoUrl: null };
const outbox = () => db.table<OutboxEntry, string>("outbox");

const DRIVER = "oid-driver-1";
const MAY_BE_MISSING =
  "This phone was not saving reliably, so the last readings you entered may be missing. Check each position after you try again.";
const DEGRADED =
  "This phone is not saving reliably. Keep the app open until this inspection has been sent.";

function queued(clientUuid: string): OutboxEntry {
  return {
    clientUuid,
    state: "queued",
    payload: { client_uuid: clientUuid, readings: [] } as unknown as SubmitPayload,
    queuedAt: Date.now(),
    attempts: 0,
    nextAttemptAt: Date.now() + 3_600_000,
    lastStatus: null,
    lastCode: null,
    fleetNumber: null,
    driverSubject: "oid-driver-1",
    legacy: false,
  };
}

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
  const reload = vi.fn();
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
                <Suspense fallback={<p>Loading.</p>}>
                  <Routes>{routes}</Routes>
                </Suspense>
              </RouteErrorBoundary>
            </Chrome>
            {options.outside}
          </MemoryRouter>
        </ActorContext>
      </ThemeContext>
    </QueryClientProvider>,
    { onCaughtError },
  );
  return { reload, onCaughtError };
}

beforeEach(async () => {
  pageBroken = true;
  setDevActorId(DRIVER);
  await db.open();
  await clearDraft();
  await outbox().clear();
  await outbox().put(queued("u-1"));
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
    const Broken = lazy(() =>
      Promise.reject(new TypeError("Failed to fetch dynamically imported module")),
    );
    const { onCaughtError } = renderAt("/fleet", <Route path="/fleet" element={<Broken />} />);

    expect(await screen.findByRole("alert")).toHaveTextContent("This page could not be shown.");
    await expectShellMounted();
    expect(onCaughtError).toHaveBeenCalledTimes(1);
  });

  it("announces the words and not the buttons beside them", async () => {
    renderAt("/fleet", <Route path="/fleet" element={<Boom />} />);

    const announced = await errorScreen();
    expect(announced).not.toContainElement(screen.getByRole("button", { name: "Try again" }));
  });

  it("reloads the page from its button off the driver's routes", async () => {
    const { reload } = renderAt("/fleet", <Route path="/fleet" element={<Boom />} />);

    await userEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(reload).toHaveBeenCalledTimes(1);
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
    const { reload } = renderAt(path, <Route path={pattern} element={<FlakyPage />} />);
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

describe("the capture error screen and the storage faults (TYRE-339)", () => {
  it("says the last readings may be missing after a degraded fault", async () => {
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
    renderAt("/capture/v1", capturePage(), { client });
    await tryAgain(user);
    await screen.findByText("This page still cannot be shown.");

    await tryAgain(user);
    await screen.findByRole("button", { name: "Trying again…" });
    expect(api).toHaveBeenCalledTimes(1);
    fail();

    expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(client.getQueryData(atNow)).toBe(contextWithoutPositions);
    expect(await errorScreen()).toHaveTextContent("This page still cannot be shown.");
  });

  it("does not hold the retry on a fetch that pauses offline", async () => {
    const user = userEvent.setup();
    const api = serveReads({ [vehicle]: captureContext() });
    renderAt("/capture/v1", capturePage(), { client: clientWithoutPositions() });
    await tryAgain(user);
    await screen.findByText("This page still cannot be shown.");
    onlineManager.setOnline(false);
    try {
      await tryAgain(user);
      expect(await screen.findByRole("button", { name: "Try again" })).toBeInTheDocument();
      expect(readsOf(api)).toEqual([]);
    } finally {
      onlineManager.setOnline(true);
    }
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
    renderAt("/my", <Route path="/my" element={<DriverHome />} />, { client });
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
    expect(readStorageFaults().degraded).toBe(false);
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
    expect(readStorageFaults().degraded).toBe(true);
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
