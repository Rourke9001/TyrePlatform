import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

import {
  heldInspection,
  heldPhoto,
  me as account,
  renderWithActor,
  requestedUrl,
  respond,
  signedInAs,
  testQueryClient,
} from "../test/fixtures";
import { expectNothingForbiddenSpoken } from "../test/spoken";
import { offTheNetwork } from "../test/withoutSignal";
import { clearDevActorId, setDevActorId } from "../api/devTenant";
import { ActorContext, type ActorState } from "../auth/actorContext";
import { ActorProvider } from "../auth/ActorProvider";
import { PageReads } from "../office/PageReads";
import { formatTenantDate } from "../time/tenantTime";
import * as outbox from "../capture/outbox";
import { clearDraft, db, saveUnits, startDraft } from "../capture/draft";
import { DriverHome } from "./DriverHome";
import { INSTALL_HINT_KEY, startInstallOffer } from "./installOffer";
import { myTasksQuery, myTripQuery, takeAnsweredTasksOff, type MyTask } from "./driver.data";
import { statusLine, statusLines } from "../test/statusLines";

const DUE = "2026-10-23T06:00:00Z";
const DUE_TEXT = formatTenantDate(DUE, "Africa/Johannesburg");

function task(
  overrides: Partial<MyTask> & Pick<MyTask, "id" | "vehicleId" | "fleetNumber">,
): MyTask {
  return {
    dueAt: DUE,
    state: "OPEN",
    overdue: false,
    captureVehicleId: overrides.vehicleId,
    ...overrides,
  };
}

const H1 = { vehicleId: "h1", fleetNumber: "H1" };
const T1 = { vehicleId: "t1", fleetNumber: "T1" };
const T2 = { vehicleId: "t2", fleetNumber: "T2" };

function onTrip(trailers = [T1, T2]) {
  return {
    trip: {
      id: "trip1",
      motive: H1,
      driver: { userId: "u0", displayName: "Test" },
      startedAt: "2026-10-22T05:00:00Z",
      startedBy: null,
      endedAt: null,
      trailers,
    },
  };
}

type Answer = { status: number; body: unknown } | "pending";

function stub(tasks: Answer, trip: Answer, me: Answer = "pending") {
  vi.stubGlobal(
    "fetch",
    vi.fn((input: RequestInfo | URL) => {
      const url = requestedUrl(input);
      const answers: Record<string, Answer | undefined> = {
        "/api/my/tasks": tasks,
        "/api/my/trip": trip,
        "/api/me": me,
      };
      const answer = answers[url];
      if (answer === undefined) throw new Error(`unstubbed ${url}`);
      if (answer === "pending") return new Promise<Response>(() => undefined);
      return Promise.resolve(respond(answer.status, answer.body));
    }),
  );
}

const ok = (body: unknown): Answer => ({ status: 200, body });

function renderHome() {
  return renderWithActor(<DriverHome />, { withRouter: true });
}

function renderWithoutAccount() {
  const client = testQueryClient();
  const page = (actor: ActorState) => (
    <QueryClientProvider client={client}>
      <ActorContext value={actor}>
        <MemoryRouter>
          <PageReads>
            <DriverHome />
          </PageReads>
        </MemoryRouter>
      </ActorContext>
    </QueryClientProvider>
  );
  const { rerender } = render(page({ status: "loading" }));
  return {
    signIn: () =>
      rerender(page(signedInAs({ displayName: "Sipho Ndlovu", timezone: "Africa/Johannesburg" }))),
  };
}

function renderAndAskForTheAccount() {
  render(
    <QueryClientProvider client={testQueryClient()}>
      <ActorProvider>
        <MemoryRouter>
          <PageReads atTop>
            <DriverHome />
          </PageReads>
        </MemoryRouter>
      </ActorProvider>
    </QueryClientProvider>,
  );
}

const down: Answer = { status: 500, body: {} };
const NO_ACCOUNT = "We could not load your account.";

function hrefOf(name: string | RegExp): string | null {
  return screen.getByRole("link", { name }).getAttribute("href");
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the driver's home", () => {
  it("lists the truck then each trailer of the trip, with their due inspections", async () => {
    stub(
      ok([
        task({ id: "k2", vehicleId: "t2", fleetNumber: "T2", overdue: true }),
        task({ id: "k1", vehicleId: "h1", fleetNumber: "H1", captureVehicleId: "h1" }),
      ]),
      ok(onTrip()),
    );
    const { container } = renderHome();

    const section = await screen.findByRole("region", { name: "Your trip" });
    const items = within(section).getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual([
      `H1, due ${DUE_TEXT}`,
      "T1",
      `T2, due ${DUE_TEXT} (overdue)`,
    ]);
    expect(within(items[0]).getByRole("link").getAttribute("href")).toBe("/capture/h1?taskId=k1");
    expect(within(items[1]).queryByRole("link")).toBeNull();
    expect(screen.queryByText("Nothing due.")).toBeNull();
    expectNothingForbiddenSpoken(container, /overdue/);
  });

  it("says nothing is due once for a trip with nothing due", async () => {
    stub(ok([]), ok(onTrip()));
    renderHome();

    await screen.findByRole("region", { name: "Your trip" });
    expect(screen.getAllByText("Nothing due.")).toHaveLength(1);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("lists a nominee's units under their own heading", async () => {
    stub(
      ok([task({ id: "k9", vehicleId: "x9", fleetNumber: "X9", captureVehicleId: "x9" })]),
      ok({ trip: null }),
    );
    const { container } = renderHome();

    const section = await screen.findByRole("region", { name: "Nominated inspections" });
    expect(within(section).getByRole("link").getAttribute("href")).toBe("/capture/x9?taskId=k9");
    expect(screen.queryByRole("region", { name: "Your trip" })).toBeNull();
    expect(screen.queryByText("You are not on a trip.")).toBeNull();
    expectNothingForbiddenSpoken(container, /nominated inspections/);
  });

  it("opens a trailer's task on the unit that pulls it, and any other task on its own unit", async () => {
    stub(
      ok([
        task({ id: "kt1", vehicleId: "t1", fleetNumber: "T1", captureVehicleId: "h1" }),
        task({ id: "kn", vehicleId: "n1", fleetNumber: "N1", captureVehicleId: "m1" }),
        task({ id: "ks", vehicleId: "s1", fleetNumber: "S1", captureVehicleId: "s1" }),
        task({ id: "ko", vehicleId: "o1", fleetNumber: "O1" }),
      ]),
      ok(onTrip([T1])),
    );
    renderHome();

    await screen.findByRole("region", { name: "Nominated inspections" });
    expect(hrefOf(/^T1,/)).toBe("/capture/h1?taskId=kt1");
    expect(hrefOf(/^N1,/)).toBe("/capture/m1?taskId=kn");
    expect(hrefOf(/^S1,/)).toBe("/capture/s1?taskId=ks");
    expect(hrefOf(/^O1,/)).toBe("/capture/o1?taskId=ko");
  });

  it("shows both sections at once and each task once", async () => {
    stub(
      ok([
        task({ id: "k1", vehicleId: "h1", fleetNumber: "H1", captureVehicleId: "h1" }),
        task({ id: "k9", vehicleId: "x9", fleetNumber: "X9", captureVehicleId: "x9" }),
      ]),
      ok(onTrip([])),
    );
    renderHome();

    const trip = await screen.findByRole("region", { name: "Your trip" });
    const nominated = screen.getByRole("region", { name: "Nominated inspections" });
    expect(
      within(trip)
        .getAllByRole("link")
        .map((a) => a.getAttribute("href")),
    ).toEqual(["/capture/h1?taskId=k1"]);
    expect(
      within(nominated)
        .getAllByRole("link")
        .map((a) => a.getAttribute("href")),
    ).toEqual(["/capture/x9?taskId=k9"]);
    expect(screen.getAllByRole("link")).toHaveLength(2);
  });

  it("says the driver is not on a trip when there is no trip and no task", async () => {
    stub(ok([]), ok({ trip: null }));
    const { container } = renderHome();

    expect(await screen.findByText("You are not on a trip.")).toBeInTheDocument();
    expect(screen.queryByRole("list")).toBeNull();
    expect(statusLines()).toEqual([]);
    expectNothingForbiddenSpoken(container, /not on a trip/);
  });

  it("links the tasks as soon as they load, while the trip is still loading", async () => {
    stub(ok([task({ id: "k1", vehicleId: "h1", fleetNumber: "H1" })]), "pending");
    renderHome();

    expect(await screen.findByRole("link", { name: /^H1,/ })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Your trip" })).toBeNull();
  });

  it("keeps the task links when the trip cannot load, and says so", async () => {
    stub(ok([task({ id: "k1", vehicleId: "h1", fleetNumber: "H1" })]), {
      status: 500,
      body: {},
    });
    const { container } = renderHome();

    expect(await statusLine()).toHaveTextContent(/trip/i);
    expect(hrefOf(/^H1,/)).toBe("/capture/h1?taskId=k1");
    expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
    expectNothingForbiddenSpoken(container, /could not load your trip/);
  });

  it("shows the trip when the tasks cannot load, and says so", async () => {
    stub({ status: 500, body: {} }, ok(onTrip()));
    const { container } = renderHome();

    expect(await statusLine()).toHaveTextContent(/inspections/i);
    const section = await screen.findByRole("region", { name: "Your trip" });
    expect(
      within(section)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["H1", "T1", "T2"]);
    expect(screen.queryByText("Nothing due.")).toBeNull();
    expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
    expectNothingForbiddenSpoken(container, /could not load your inspections/);
  });

  it("names the heading while both reads are pending", async () => {
    stub("pending", "pending");
    renderHome();

    expect(screen.getByRole("heading", { level: 1 })).toBeInTheDocument();
    expect(await screen.findByText("Loading your trip…")).toBeInTheDocument();
    expect(screen.getByText("Loading your inspections…")).toBeInTheDocument();
  });
});

const reading = {
  vehicle_id: "t1",
  position_id: "p1",
  tyre_id: null,
  pressure_kpa: null,
  pressure_temperature: "UNKNOWN" as const,
  damage_flag: false,
  damage_type: null,
  note: null,
  tyre_differs: false,
  treads: [9, 9, 9],
  granularity_mm: 1,
  seconds: 5,
  warnings: [],
};
const readT1At = async (submittedAt: string) => {
  await db.open();
  await db.table("outbox").put(
    heldInspection("held-1", {
      payload: { submitted_at: submittedAt, readings: [reading] },
    }),
  );
};
const sameDay = task({ id: "same-day", ...T1, dueAt: "2026-12-07T21:59:59Z" });
const nextDay = task({ id: "next-day", ...T1, dueAt: "2026-12-08T21:59:59Z" });
const offered = (name: RegExp) =>
  screen.queryAllByRole("link", { name }).map((link) => link.getAttribute("href"));

describe("a task whose inspection is on this phone", () => {
  afterEach(() => db.table("outbox").clear());

  it.each([
    ["queued", 401, false],
    ["queued", 500, false],
    ["sending", null, false],
    ["failed", 422, true],
  ] as const)(
    "%s, last answered %s: offered to start again is %s",
    async (state, lastStatus, offered) => {
      await db.open();
      await db
        .table("outbox")
        .put(heldInspection("held-1", { state, lastStatus, payload: { task_id: "k1" } }));
      stub(ok([task({ id: "k1", ...H1 }), task({ id: "k2", ...T1 })]), ok({ trip: null }));
      renderHome();

      await screen.findByRole("link", { name: /^T1,/ });
      await waitFor(() =>
        expect(screen.queryByRole("link", { name: /^H1,/ }) !== null).toBe(offered),
      );
    },
  );

  it("is not offered when it is due by the end of the tenant's day of the inspection, and is from the next day", async () => {
    await readT1At("2026-12-06T22:30:00Z");
    stub(ok([sameDay, nextDay]), ok({ trip: null }));
    renderHome();

    await screen.findAllByRole("link", { name: /^T1,/ });
    await waitFor(() => expect(offered(/^T1,/)).toEqual(["/capture/t1?taskId=next-day"]));
  });

  describe.each([
    ["23:30", "2026-12-07T21:30:00Z"],
    ["00:30", "2026-12-06T22:30:00Z"],
  ])("sent off at %s, while the account and its zone are not there", (_, submittedAt) => {
    it("is not offered, whatever day it is due, until the zone says which day that was", async () => {
      await readT1At(submittedAt);
      stub(ok([task({ id: "other", ...H1 }), sameDay, nextDay]), ok(onTrip([T1])));
      const { signIn } = renderWithoutAccount();
      await screen.findByRole("link", { name: "H1" });
      await waitFor(() => expect(offered(/^T1/)).toEqual([]));
      expect(screen.getByText("T1")).toBeInTheDocument();
      signIn();
      expect(offered(/^T1,/)).toEqual(["/capture/t1?taskId=next-day"]);
    });

    it("does not say that nothing is due", async () => {
      await readT1At(submittedAt);
      stub(ok([sameDay]), ok(onTrip([T1])));
      const { signIn } = renderWithoutAccount();
      await screen.findByText("T1");
      await waitFor(() => expect(screen.queryByText(/^Loading/)).toBeNull());
      await waitFor(() => expect(offered(/^T1/)).toEqual([]));
      expect(screen.queryByText("Nothing due.")).toBeNull();
      const place = screen.getByRole("region", { name: "Your trip" }).querySelector("ul + p");
      expect(place?.textContent, "a line that holds the place").toBe("\u00a0");
      signIn();
      expect(screen.getByText("Nothing due.")).toBe(place);
    });

    it("keeps the empty line when the truck turns out to be due again, so that nothing below it moves", async () => {
      await readT1At(submittedAt);
      stub(ok([task({ id: "other", ...T2 }), sameDay, nextDay]), ok(onTrip([T1])));
      const { signIn } = renderWithoutAccount();
      await screen.findByRole("region", { name: "Nominated inspections" });
      await waitFor(() => expect(offered(/^T1/)).toEqual([]));
      const line = () => screen.getByRole("region", { name: "Your trip" }).querySelector("ul + p");
      expect(line()?.textContent).toBe("\u00a0");
      signIn();
      expect(offered(/^T1,/)).toEqual(["/capture/t1?taskId=next-day"]);
      expect(line()?.textContent).toBe("\u00a0");
    });

    it("goes from the list when it is sent, and comes back if the server still has it", async () => {
      const client = testQueryClient();
      const { queryKey } = myTasksQuery();
      client.setQueryData(queryKey, [task({ id: "other", ...H1 }), sameDay, nextDay]);
      const { payload } = heldInspection("sent-1", {
        payload: { submitted_at: submittedAt, readings: [reading] },
      });
      await takeAnsweredTasksOff(client, payload, null);
      expect(client.getQueryData<MyTask[]>(queryKey)?.map((t) => t.id)).toEqual(["other"]);
      expect(client.getQueryState(queryKey)?.isInvalidated).toBe(true);
    });
  });
});

describe("while the driver's account is not there", () => {
  const known = ok(account({ displayName: "Sipho Ndlovu", timezone: "Africa/Johannesburg" }));
  const late = task({ id: "k1", ...H1, overdue: true });

  afterEach(() => db.table("outbox").clear());

  it.each([
    ["is on its way", "pending"],
    ["has failed", down],
  ] as const)("and %s, a row shows the truck and that it is overdue, and no day", async (_, me) => {
    stub(ok([late, task({ id: "k2", ...T1 })]), ok(onTrip([T1])), me);
    renderAndAskForTheAccount();
    if (me !== "pending") await screen.findByText(NO_ACCOUNT);
    expect(await screen.findByRole("link", { name: "H1 (overdue)" })).toBeVisible();
    expect(screen.getByRole("link", { name: "T1" })).toBeVisible();
    for (const day of screen.getAllByText(/2026/)) expect(day).not.toBeVisible();
  });

  it.each([
    ["is on its way", "pending"],
    ["has failed", down],
  ] as const)("and %s, says that nothing is due, which the server knows", async (_, me) => {
    stub(ok([]), ok(onTrip()), me);
    renderAndAskForTheAccount();
    expect(await screen.findByText("Nothing due.")).toBeVisible();
    await waitFor(() => expect(screen.queryByText(/^Loading/)).toBeNull());
    expect(statusLines()).toEqual([]);
  });

  it("and has failed, says so where an inspection waits and nothing seems due", async () => {
    await db.open();
    await db.table("outbox").put(heldInspection("held-1", { payload: { task_id: "k1" } }));
    stub(ok([late]), ok(onTrip()), down);
    renderAndAskForTheAccount();
    expect(await screen.findByText(NO_ACCOUNT)).toBeVisible();
    await waitFor(() => expect(screen.queryByRole("link", { name: /^H1/ })).toBeNull());
    expect(screen.queryByText("Nothing due.")).toBeNull();
    expect(screen.getByText(NO_ACCOUNT)).toBeVisible();
  });

  it("and has failed, says so on no trip, where the waiting inspection took the last row off", async () => {
    await readT1At("2026-12-06T22:30:00Z");
    stub(ok([sameDay, nextDay]), ok({ trip: null }), down);
    renderAndAskForTheAccount();
    expect(await screen.findByText("You are not on a trip.")).toBeVisible();
    expect(await screen.findByText(NO_ACCOUNT)).toBeVisible();
    expect(offered(/^T1/)).toEqual([]);
    stub(ok([sameDay, nextDay]), ok({ trip: null }), known);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(offered(/^T1,/)).toEqual(["/capture/t1?taskId=next-day"]));
    expect(screen.queryByText(NO_ACCOUNT)).toBeNull();
  });

  it("says that it did not load, and shows the days when Try again brings it", async () => {
    stub(ok([late]), ok(onTrip()), down);
    renderAndAskForTheAccount();
    const said = await screen.findByText(NO_ACCOUNT);
    stub(ok([late]), ok(onTrip()), known);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(
      await screen.findByRole("link", { name: `H1, due ${DUE_TEXT} (overdue)` }),
    ).toBeVisible();
    expect(said).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  });

  it("does not speak of it when nothing on the page waits for it", async () => {
    stub(ok([]), ok({ trip: null }), down);
    renderAndAskForTheAccount();
    await screen.findByText("You are not on a trip.");
    await act(() => Promise.resolve());
    expect(screen.queryByText(NO_ACCOUNT)).toBeNull();
  });
});

describe("a refresh that fails with the list in hand", () => {
  it("keeps the task links and says the list may be out of date", async () => {
    const client = testQueryClient();
    client.setQueryData(myTasksQuery().queryKey, [
      task({ id: "k1", vehicleId: "h1", fleetNumber: "H1" }),
    ]);
    client.setQueryData(myTripQuery().queryKey, onTrip([T1]));
    stub({ status: 500, body: {} }, ok(onTrip([T1])));
    renderWithActor(<DriverHome />, { withRouter: true, client });

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /^We could not check your inspections\..*What you see was read at \d\d:\d\d\.$/,
    );
    expect(hrefOf(/^H1,/)).toBe("/capture/h1?taskId=k1");
  });

  it("keeps the trip and says it may be out of date", async () => {
    const client = testQueryClient();
    client.setQueryData(myTasksQuery().queryKey, []);
    client.setQueryData(myTripQuery().queryKey, onTrip([T1]));
    stub(ok([]), { status: 500, body: {} });
    renderWithActor(<DriverHome />, { withRouter: true, client });

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /^We could not check your trip\..*What you see was read at \d\d:\d\d\.$/,
    );
    const section = screen.getByRole("region", { name: "Your trip" });
    expect(
      within(section)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["H1", "T1"]);
  });

  it("does not let the list look younger when a sent inspection takes a task off", async () => {
    const client = testQueryClient();
    const readAt = Date.UTC(2026, 11, 10, 6, 52);
    const { queryKey } = myTasksQuery();
    client.setQueryData(queryKey, [task({ id: "k1", ...H1 }), task({ id: "k2", ...T1 })], {
      updatedAt: readAt,
    });
    client.setQueryData(myTripQuery().queryKey, onTrip([T1]));
    stub({ status: 500, body: {} }, ok(onTrip([T1])));
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2026, 11, 10, 9) });
    try {
      renderWithActor(<DriverHome />, {
        withRouter: true,
        client,
        actor: { timezone: "Africa/Johannesburg" },
      });
      await screen.findByText(/read at 08:52\.$/);
      const { payload } = heldInspection("sent-1", { payload: { task_id: "k1" } });
      await act(() => takeAnsweredTasksOff(client, payload, "Africa/Johannesburg"));

      await waitFor(() => expect(screen.queryByRole("link", { name: /^H1,/ })).toBeNull());
      expect(hrefOf(/^T1,/)).toBe("/capture/t1?taskId=k2");
      expect(await screen.findByText(/read at 08:52\.$/)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the install hint (TYRE-154)", () => {
  let stopOffer: () => void;
  let read: MockInstance<typeof outbox.readHeldWork>;
  const STEPS = "Add this app to your Home Screen";
  const BUTTON = "Install this app";

  beforeEach(async () => {
    await db.open();
    await clearDraft();
    await db.table("outbox").clear();
    stopOffer = startInstallOffer(window);
    read = vi.spyOn(outbox, "readHeldWork");
  });

  afterEach(() => {
    stopOffer();
    Reflect.deleteProperty(window.navigator, "standalone");
    Reflect.deleteProperty(window.navigator, "maxTouchPoints");
    vi.restoreAllMocks();
  });

  function asIPhone() {
    Object.defineProperty(window.navigator, "standalone", { value: false, configurable: true });
    Object.defineProperty(window.navigator, "maxTouchPoints", { value: 5, configurable: true });
  }

  function offerInstall() {
    const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
      prompt: vi.fn(() => Promise.resolve()),
    });
    act(() => {
      window.dispatchEvent(event);
    });
    return event.prompt;
  }

  const steps = () => screen.findByRole("status", { name: STEPS });
  const button = () => screen.findByRole("status", { name: BUTTON });
  const noHint = () => {
    expect(screen.queryByRole("status", { name: STEPS })).toBeNull();
    expect(screen.queryByRole("status", { name: BUTTON })).toBeNull();
  };

  async function waitForHintToMount() {
    await screen.findByRole("link", { name: /^H1,/ });
    await act(() => Promise.resolve());
  }

  async function readAnswered() {
    await vi.waitFor(() => {
      expect(read).toHaveBeenCalled();
    });
    await (read.mock.results[0].value as Promise<unknown>).catch(() => undefined);
    await act(() => Promise.resolve());
  }

  function blockHintStorage(method: "getItem" | "setItem") {
    const real: unknown = Reflect.get(Storage.prototype, method);
    vi.spyOn(Storage.prototype, method).mockImplementation(function (
      this: Storage,
      ...args: string[]
    ) {
      if (args[0] === INSTALL_HINT_KEY) throw new Error("blocked");
      return Reflect.apply(real as () => unknown, this, args) as never;
    });
  }

  const lists = () => stub(ok([task({ id: "k1", ...H1 })]), ok({ trip: null }));
  const heading = () => screen.getByRole("heading", { level: 1 });

  it("shows the steps on an iPhone, as the screen's last block", async () => {
    lists();
    asIPhone();
    const { container } = renderHome();

    const region = await steps();
    expect(region.textContent).toContain(
      "Tap Share, then Add to Home Screen. If you cannot see Share, tap the menu button (...) first.",
    );
    expect(region.textContent).toContain(
      "You will sign in once more when you open it from the Home Screen.",
    );
    expect(container.querySelector("section")?.lastElementChild).toContainElement(region);
    expect(region).not.toContainElement(screen.getByRole("button", { name: "Got it" }));
    expectNothingForbiddenSpoken(container, /add this app to your home screen/);
  });

  it("leaves the tasks and the trip where they were", async () => {
    stub(
      ok([
        task({ id: "k2", vehicleId: "t2", fleetNumber: "T2", overdue: true }),
        task({ id: "k1", vehicleId: "h1", fleetNumber: "H1", captureVehicleId: "h1" }),
      ]),
      ok(onTrip()),
    );
    asIPhone();
    renderHome();

    const trip = await screen.findByRole("region", { name: "Your trip" });
    expect(
      within(trip)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual([`H1, due ${DUE_TEXT}`, "T1", `T2, due ${DUE_TEXT} (overdue)`]);
    expect(hrefOf(/^H1,/)).toBe("/capture/h1?taskId=k1");
    const region = await steps();
    expect(trip.compareDocumentPosition(region) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('"Got it" removes it, writes the key, and puts focus on the heading', async () => {
    lists();
    asIPhone();
    renderHome();
    await steps();

    await userEvent.setup().click(screen.getByRole("button", { name: "Got it" }));

    noHint();
    expect(window.localStorage.getItem(INSTALL_HINT_KEY)).toBe("dismissed");
    expect(document.activeElement).toBe(heading());
  });

  it("shows none on a later render once dismissed", async () => {
    window.localStorage.setItem(INSTALL_HINT_KEY, "dismissed");
    lists();
    asIPhone();
    renderHome();
    await waitForHintToMount();

    expect(read).not.toHaveBeenCalled();
    noHint();
  });

  it("keeps a dismissal through a remount when the store cannot be written", async () => {
    blockHintStorage("setItem");
    lists();
    asIPhone();
    const first = renderHome();
    await steps();
    await userEvent.setup().click(screen.getByRole("button", { name: "Got it" }));
    first.unmount();
    read.mockClear();

    renderHome();
    await waitForHintToMount();

    expect(read).not.toHaveBeenCalled();
    noHint();
  });

  it("stays hidden while a draft is held, whoever captured it", async () => {
    await startDraft({
      driverSubject: "oid-someone-else",
      vehicleId: "v9",
      taskId: null,
      startedAt: "2026-11-19T06:00:00Z",
    });
    lists();
    asIPhone();
    renderHome();
    await waitForHintToMount();
    await readAnswered();

    noHint();
  });

  it("stays hidden while an outbox entry is held, refused included", async () => {
    await db.table("outbox").put({ clientUuid: "held-1", state: "failed" });
    lists();
    asIPhone();
    renderHome();
    await waitForHintToMount();
    await readAnswered();

    noHint();
  });

  it("stays hidden while only a photograph is held (TYRE-152)", async () => {
    await db.table("photos").put(heldPhoto());
    lists();
    asIPhone();
    renderHome();
    await waitForHintToMount();
    await readAnswered();

    noHint();
    await db.table("photos").clear();
  });

  it("stays hidden while the held read is out", async () => {
    read.mockReturnValue(new Promise(() => undefined));
    lists();
    asIPhone();
    renderHome();
    await waitForHintToMount();
    await vi.waitFor(() => {
      expect(read).toHaveBeenCalled();
    });
    await act(() => Promise.resolve());

    noHint();
  });

  it("stays hidden when the held read fails", async () => {
    vi.spyOn(db.drafts, "get").mockRejectedValue(new Error("storage blocked"));
    lists();
    asIPhone();
    renderHome();
    await waitForHintToMount();
    await readAnswered();

    noHint();
  });

  it("stays hidden while there is no signal to read the lists with", async () => {
    lists();
    asIPhone();
    await offTheNetwork(async () => {
      renderHome();
      await screen.findByText("We will load your trip when it is back.");
      await act(() => Promise.resolve());

      expect(read).not.toHaveBeenCalled();
      noHint();
    });
  });

  it("waits for the lists before it shows", async () => {
    stub("pending", "pending");
    asIPhone();
    renderHome();
    await screen.findByText("Loading your trip…");
    await act(() => Promise.resolve());

    expect(read).not.toHaveBeenCalled();
    noHint();
  });

  it('shows the button for Chrome\'s event, and "No thanks" ends it for good', async () => {
    lists();
    offerInstall();
    const { container } = renderHome();

    const region = await button();
    expect(region.textContent).toContain("It opens from your Home screen like any other app.");
    for (const name of ["Install", "No thanks"]) {
      expect(region).not.toContainElement(screen.getByRole("button", { name }));
    }
    expectNothingForbiddenSpoken(container, /install this app/);

    await userEvent.setup().click(screen.getByRole("button", { name: "No thanks" }));

    noHint();
    expect(window.localStorage.getItem(INSTALL_HINT_KEY)).toBe("dismissed");
    expect(document.activeElement).toBe(heading());
  });

  it('"Install" opens Chrome\'s dialog once and the hint goes without writing the key', async () => {
    lists();
    const prompt = offerInstall();
    renderHome();
    await button();

    await userEvent.setup().click(screen.getByRole("button", { name: "Install" }));

    expect(prompt).toHaveBeenCalledTimes(1);
    noHint();
    expect(window.localStorage.getItem(INSTALL_HINT_KEY)).toBeNull();
    expect(document.activeElement).toBe(heading());
  });

  it("shows the button when Chrome's event arrives after the screen mounted", async () => {
    lists();
    renderHome();
    await waitForHintToMount();

    offerInstall();

    await button();
  });

  it("shows nothing on Android with no event", async () => {
    lists();
    renderHome();
    await waitForHintToMount();

    expect(read).not.toHaveBeenCalled();
    noHint();
  });

  it("shows the steps under StrictMode, as main.tsx renders", async () => {
    lists();
    asIPhone();
    renderWithActor(
      <StrictMode>
        <DriverHome />
      </StrictMode>,
      { withRouter: true },
    );

    await steps();
  });

  it("shows the steps when the store cannot be read", async () => {
    blockHintStorage("getItem");
    lists();
    asIPhone();
    renderHome();

    await steps();
  });
});

describe("what is open on this phone (TYRE-319, TYRE-448)", () => {
  const DRIVER = "oid-driver-1";
  const AT = "2026-11-20T06:00:00.000Z";
  const heldH1 = {
    vehicleId: "h1",
    taskId: "k1",
    fleetNumber: "H1",
    startedAt: AT,
    driverSubject: DRIVER,
    legacy: false,
    tally: { kind: "count" as const, fleetNumber: "H1", read: 0 },
  };

  beforeEach(async () => {
    await db.open();
    await clearDraft();
    await db.table("outbox").clear();
    setDevActorId(DRIVER);
  });

  afterEach(async () => {
    clearDevActorId();
    vi.restoreAllMocks();
    await clearDraft();
  });

  const hold = (
    over: { driverSubject?: string; taskId?: string | null; fleetNumber?: string | null } = {},
  ) =>
    startDraft({
      driverSubject: DRIVER,
      vehicleId: "h1",
      taskId: "k1",
      startedAt: AT,
      fleetNumber: "H1",
      ...over,
    });
  const lists = () => stub(ok([task({ id: "k2", ...H1 })]), ok(onTrip()));
  const taskRow = () => screen.findByRole("link", { name: `H1, due ${DUE_TEXT}` });

  it("lists the driver's own held draft above every task, and continues it last", async () => {
    await hold();
    lists();
    const { container } = renderHome();

    const card = await screen.findByRole("region", { name: "Open on this phone" });
    const first = await taskRow();
    expect(card.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const go = screen.getByRole("link", { name: "Continue H1" });
    expect(go).toHaveAttribute("href", "/capture/h1?taskId=k1");
    expect(card.contains(go)).toBe(false);
    const section = container.querySelector("section.driver-home");
    expect(section?.lastElementChild?.contains(go)).toBe(true);
    expect(screen.queryByRole("heading", { name: "My inspections" })).toBeNull();
    expect(screen.queryByRole("link", { name: /^Carry on/ })).toBeNull();
  });

  it("says below Continue that the account did not load, where it moves nothing", async () => {
    await hold();
    stub(ok([task({ id: "k2", ...H1 })]), ok(onTrip()), down);
    renderAndAskForTheAccount();
    const go = await screen.findByRole("link", { name: "Continue H1" });
    const said = await screen.findByText(NO_ACCOUNT);
    expect(go.compareDocumentPosition(said)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("links a draft with no task to the unit alone", async () => {
    await hold({ taskId: null });
    lists();
    renderHome();

    expect(await screen.findByRole("link", { name: "Continue H1" })).toHaveAttribute(
      "href",
      "/capture/h1",
    );
  });

  it("names a draft with no fleet number as your inspection", async () => {
    await hold({ fleetNumber: null });
    lists();
    renderHome();

    expect(
      await screen.findByRole("link", { name: "Continue your inspection" }),
    ).toBeInTheDocument();
  });

  it("shows no row for another driver's draft", async () => {
    await hold({ driverSubject: "oid-other" });
    lists();
    renderHome();

    await taskRow();
    expect(screen.queryByRole("region", { name: "Open on this phone" })).toBeNull();
    expect(screen.queryByRole("link", { name: /^Continue/ })).toBeNull();
  });

  it("a rejected draft read shows the task rows without the held draft", async () => {
    vi.spyOn(outbox, "readHeldDraft").mockRejectedValue(new Error("idb"));
    lists();
    renderHome();

    await taskRow();
    expect(screen.queryByRole("link", { name: /^Continue/ })).toBeNull();
    expect(statusLines()).toEqual([]);
    expect(screen.queryByText(/^Loading/)).toBeNull();
  });

  it("keeps the trip and Continue when the inspections do not load", async () => {
    await hold();
    stub({ status: 429, body: { code: "rate_limited", message: "slow down" } }, ok(onTrip()));
    renderHome();

    expect(await screen.findByText("We could not load your inspections.")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Your trip" })).toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "Continue H1" })).toBeInTheDocument();
    expect(screen.queryByText(/^Loading/)).toBeNull();
  });

  it("says at once that there is no signal, keeps Continue and offers no install", async () => {
    await hold();
    lists();
    await offTheNetwork(async () => {
      renderWithActor(<DriverHome />, { withRouter: true });

      expect(
        await screen.findByText("We will load your inspections when it is back."),
      ).toBeInTheDocument();
      expect(screen.getByText("We will load your trip when it is back.")).toBeInTheDocument();
      expect(await screen.findByRole("link", { name: "Continue H1" })).toBeInTheDocument();
      expect(screen.queryByRole("button")).toBeNull();
    });
    expect(await taskRow()).toBeInTheDocument();
    expect(screen.queryByText(/signal/)).toBeNull();
  });

  it("paints no task row before the draft read has settled", async () => {
    let settle: (d: typeof heldH1) => void = () => undefined;
    vi.spyOn(outbox, "readHeldDraft").mockReturnValue(new Promise((resolve) => (settle = resolve)));
    lists();
    const client = testQueryClient();
    renderWithActor(<DriverHome />, { withRouter: true, client });

    await waitFor(() =>
      expect(client.getQueryState(myTasksQuery().queryKey)?.status).toBe("success"),
    );
    expect(screen.getByText("Loading what is open on this phone…")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^H1,/ })).toBeNull();

    act(() => settle(heldH1));
    expect(await screen.findByRole("link", { name: "Continue H1" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: `H1, due ${DUE_TEXT}` })).toBeInTheDocument();
  });

  it("says what it still reads on the phone as soon as one of the lists is there", async () => {
    vi.spyOn(outbox, "readHeldDraft").mockReturnValue(new Promise(() => undefined));
    stub(ok([task({ id: "k2", ...H1 })]), "pending");
    renderHome();

    expect(await screen.findByText("Loading what is open on this phone…")).toBeInTheDocument();
    expect(screen.getByText("Loading your trip…")).toBeInTheDocument();
    expect(screen.queryByText("Loading your inspections…")).toBeNull();
  });

  it("reads a draft from before the slice as a count", async () => {
    await hold();
    lists();
    renderHome();
    const card = await screen.findByRole("region", { name: "Open on this phone" });
    expect(within(card).getByText("H1")).toBeInTheDocument();
    expect(within(card).getByText("0 tyres read")).toBeInTheDocument();
  });

  it("lists each unit of the rig the draft holds", async () => {
    const { clientUuid } = await hold();
    await saveUnits(clientUuid, [
      { vehicleId: "h1", fleetNumber: "H14", positions: 22 },
      { vehicleId: "a", fleetNumber: "LINK-A", positions: 8 },
      { vehicleId: "b", fleetNumber: "LINK-B", positions: 8 },
    ]);
    lists();
    renderHome();
    const card = await screen.findByRole("region", { name: "Open on this phone" });
    expect(within(card).getAllByText("0 of 8 tyres read")).toHaveLength(2);
    expect(within(card).getByText("0 of 22 tyres read")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Continue H14 + 2" })).toBeInTheDocument();
  });
});

describe("Today's heading", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("greets the driver by the tenant's hour under the tenant's long date", async () => {
    stub(ok([]), ok({ trip: null }));
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 11, 10, 7));
    const { container } = renderWithActor(<DriverHome />, {
      withRouter: true,
      actor: { displayName: "Sipho Ndlovu", timezone: "Africa/Johannesburg" },
    });

    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1).toHaveTextContent("Morning, Sipho");
    expect(screen.getByText("Thursday 10 December")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Morning, Sipho" })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(/^Loading/)).toBeNull());
    expectNothingForbiddenSpoken(container, /morning, sipho/);
  });

  it("has no greeting and no date until the tenant's zone is known", async () => {
    stub(ok([]), ok({ trip: null }));
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 11, 10, 22, 30));
    const { signIn } = renderWithoutAccount();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("My inspections");
    expect(screen.queryByText(/December/)).toBeNull();
    signIn();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Morning, Sipho");
    expect(screen.getByText("Friday 11 December")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(/^Loading/)).toBeNull());
  });

  it("reads the day and the greeting again when the driver comes back to the page", async () => {
    stub(ok([]), ok({ trip: null }));
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2026, 11, 10, 17));
    renderWithActor(<DriverHome />, {
      withRouter: true,
      actor: { displayName: "Sipho Ndlovu", timezone: "Africa/Johannesburg" },
    });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Evening, Sipho");
    await waitFor(() => expect(screen.queryByText(/^Loading/)).toBeNull());

    vi.setSystemTime(Date.UTC(2026, 11, 11, 5));
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Morning, Sipho");
    expect(screen.getByText("Friday 11 December")).toBeInTheDocument();
  });

  it("moves to the new day when it begins while the page is in view", async () => {
    stub(ok([]), ok({ trip: null }));
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(Date.UTC(2026, 11, 10, 21, 59));
    renderWithActor(<DriverHome />, {
      withRouter: true,
      actor: { displayName: "Sipho Ndlovu", timezone: "Africa/Johannesburg" },
    });
    expect(screen.getByText("Thursday 10 December")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(screen.getByText("Friday 11 December")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(/^Loading/)).toBeNull());
  });
});
