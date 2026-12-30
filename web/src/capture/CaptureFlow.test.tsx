import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { focusManager, onlineManager, QueryClient, QueryObserver } from "@tanstack/react-query";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import Dexie from "dexie";

import { Link, Route, Routes, useLocation, useNavigate, useNavigationType } from "react-router";

import { TimedOut } from "../api/deadline";
import { clearDevActorId, setDevActorId } from "../api/devTenant";
import { officeQueryClient } from "../api/queryClient";
import { allowFreshTokenAgain } from "../api/token";
import { DriverHome } from "../driver/DriverHome";
import { myTasksQuery, type MyTask } from "../driver/driver.data";
import {
  captureContext,
  heldInspection,
  heldPhoto,
  renderWithActor,
  respond,
  stubObjectUrls,
  testQueryClient,
} from "../test/fixtures";
import {
  dashboardRefreshKeys,
  exceptionRecordKey,
  observationsKey,
  tripBlockersKey,
  tyreDifferencesKey,
  tyreHistoryKey,
  unitConditionKey,
  unitInspectionKey,
  unitInspectionsKey,
  unitKey,
  unitTasksKey,
} from "../fleet/unit/queryKeys";
import { markSpareAbsent, savePosition } from "../test/draftStore";
import { expectNothingForbiddenSpoken } from "../test/spoken";
import { offTheNetwork, withoutSignal } from "../test/withoutSignal";
import { Chrome } from "../shell/Chrome";
import { Page } from "../shell/Page";
import { deriveBrandTheme } from "../theme/derive";
import { ThemeContext } from "../theme/themeContext";
import { formatTenantDate, formatTenantInstant } from "../time/tenantTime";
import { CaptureRoute, FreshPageRoutes } from "../routes";
import { CaptureFlow } from "./CaptureFlow";
import type { CaptureContext } from "./captureContext";
import { captureContextKey } from "./captureContext";
import {
  cellKey,
  clearDraft,
  db,
  loadDraft,
  startDraft,
  type Draft,
  type DraftPosition,
} from "./draft";
import { PRESSURE_FINISH_DELAY_MS } from "./keypadHolds";
import { flushOutbox, listOutbox } from "./outbox";
import { photoTable } from "./photoQueue";
import { readStorageFaults, writeFailed } from "./storageFaults";

vi.mock("../api/token", { spy: true });

const DRIVER = "oid-driver-1";
const branding = { displayName: "Sandbox Fleet", primaryColor: "#E2202A", logoUrl: null };
const sandboxTheme = { branding, theme: deriveBrandTheme(branding.primaryColor) };

function renderFlow(options: Parameters<typeof renderWithActor>[1] = {}) {
  return renderWithActor(<CaptureFlow vehicleId="v1" taskId={null} />, {
    withRouter: true,
    ...options,
  });
}

const context: CaptureContext = captureContext();

const twoPositions: CaptureContext = {
  ...context,
  positions: [context.positions[0], { ...context.positions[0], id: "p2", code: "2", sequence: 2 }],
};

const rigMotive: CaptureContext = {
  ...context,
  combination: {
    id: "c1",
    members: [
      { vehicleId: "v1", fleetNumber: "BAC039SP", sequence: 1, descriptor: "Horse" },
      { vehicleId: "v2", fleetNumber: "BAC711TR", sequence: 2, descriptor: "Link 1" },
    ],
  },
};

const trailer: CaptureContext = {
  ...context,
  vehicleId: "v2",
  fleetNumber: "BAC711TR",
  unitKind: "TRAILER",
  lastOdometerKm: null,
  lastOdometerAt: null,
  combination: null,
  // Positions belong to an axle configuration, not a vehicle, so like units on
  // one rig share position ids. The trailer repeats the motive unit's p1 and p2
  // for that reason.
  positions: [
    { ...context.positions[0], vehicleId: "v2", code: "1", sequence: 1 },
    { ...context.positions[0], id: "p2", vehicleId: "v2", code: "2", sequence: 2 },
  ],
};

const withSpare: CaptureContext = {
  ...context,
  positions: [
    context.positions[0],
    {
      ...context.positions[0],
      id: "s1",
      code: "S",
      sequence: 99,
      isSpare: true,
      axleClass: "SPARE",
      side: null,
      axleNumber: null,
      targetKpa: null,
    },
  ],
};

const spareOnly: CaptureContext = {
  ...context,
  positions: [
    {
      ...context.positions[0],
      id: "s1",
      code: "S",
      sequence: 1,
      isSpare: true,
      axleClass: "SPARE",
      side: null,
      axleNumber: null,
      targetKpa: null,
    },
  ],
};

function stubApi(
  submitStatus = 201,
  served: CaptureContext[] = [context],
  submitCode: string | null = null,
  myTasks: MyTask[] | "pending" | "failed" = [],
) {
  const byId = new Map(served.map((c) => [c.vehicleId, c]));
  const api = vi.fn((url: string, init?: { method?: string; body?: string }): Promise<unknown> => {
    if (url.startsWith("/api/my/tasks")) {
      if (myTasks === "pending") return new Promise<never>(() => undefined);
      if (myTasks === "failed") return Promise.reject(new TypeError("Failed to fetch"));
      return Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(myTasks) });
    }
    if (init?.method === "POST") {
      const reply =
        submitStatus < 400 ? { inspectionId: "i1" } : { code: submitCode, message: "refused" };
      return Promise.resolve({
        ok: submitStatus < 400,
        status: submitStatus,
        json: () => Promise.resolve(reply),
        text: () => Promise.resolve(JSON.stringify(reply)),
      });
    }
    const asked = byId.get(url.split("?")[0].split("/").pop() ?? "");
    return Promise.resolve(
      asked
        ? { ok: true, status: 200, json: () => Promise.resolve(asked) }
        : {
            ok: false,
            status: 404,
            json: () => Promise.resolve({}),
            text: () => Promise.resolve(JSON.stringify({})),
          },
    );
  });
  vi.stubGlobal("fetch", api);
  return api;
}

function contextReads(api: ReturnType<typeof stubApi>): string[] {
  return api.mock.calls
    .filter(([url, init]) => init?.method !== "POST" && url.startsWith("/api/capture/vehicles/"))
    .map(([url]) => url);
}

async function capturePosition(user: UserEvent) {
  await user.click(await screen.findByRole("button", { name: /^Position 1,/ }));
  await enterReadings(user);
}

async function enterTreads(user: UserEvent) {
  const treads = [
    ["1", "3"],
    ["1", "3"],
    ["1", "4"],
  ];
  for (let i = 0; i < treads.length; i++) {
    for (const d of treads[i]) {
      await user.click(screen.getByRole("button", { name: d }));
    }
    const next = i + 1 < treads.length ? `Tread reading ${i + 2} of ${treads.length}` : "Pressure";
    await waitFor(() =>
      expect(screen.getByLabelText(next)).toHaveAttribute("aria-current", "true"),
    );
  }
}

async function enterReadings(user: UserEvent) {
  await enterTreads(user);
  for (const d of ["8", "0", "0"]) {
    await user.click(screen.getByRole("button", { name: d }));
  }
  const answer = screen.queryByRole("button", { name: /seen it ›/i });
  if (answer) await user.click(answer);
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: /done ›|seen it ›/i })).toBeNull(),
  );
}

beforeEach(async () => {
  await db.open();
  await clearDraft();
  await db.table("outbox").clear();
  setDevActorId(DRIVER);
});

afterEach(async () => {
  clearDevActorId();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await clearDraft();
  await db.table("outbox").clear();
  await db.table("photos").clear();
});

const newUser = () => userEvent.setup();

describe("CaptureFlow", () => {
  it("refuses to start when the reference data has not loaded", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    renderFlow();

    expect(await screen.findByRole("alert")).toHaveTextContent(/connect|signal|load/i);
    expect(screen.queryByRole("button", { name: /start inspection/i })).toBeNull();
    expect(screen.getByRole("button", { name: /reload vehicle/i })).toBeInTheDocument();
  });

  it("names the vehicle being inspected in the document title", async () => {
    const branding = { displayName: "Sandbox Fleet", primaryColor: "#E2202A", logoUrl: null };
    stubApi(201);
    renderWithActor(
      <ThemeContext value={{ branding, theme: deriveBrandTheme(branding.primaryColor) }}>
        <Page name="Inspection">
          <CaptureFlow vehicleId="v1" taskId={null} />
        </Page>
      </ThemeContext>,
    );
    await waitFor(() => expect(document.title).toBe("Inspection, Sandbox Fleet"));
    await waitFor(() =>
      expect(document.title).toBe(`Inspection of ${context.fleetNumber}, Sandbox Fleet`),
    );
  });

  it("confirms a submitted inspection in words", async () => {
    const user = newUser();
    stubApi(201);
    renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    await user.click(screen.getByRole("button", { name: /submit inspection/i }));

    expect(await screen.findByRole("status")).toHaveTextContent(/sent|recorded/i);
  });

  it("sends the inspection, then its photographs, without waiting on them", async () => {
    const user = newUser();
    const api = stubApi(201);
    let releasePut: (r: Response) => void = () => undefined;
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: { method?: string; body?: string }) => {
        calls.push(init?.method ?? "GET");
        if (init?.method === "PUT") {
          return new Promise<Response>((resolve) => (releasePut = resolve));
        }
        return api(url, init);
      }),
    );
    renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    const draft = await loadDraft();
    const cell = Object.values(draft?.positions ?? {})[0];
    await photoTable().put({
      clientUuid: "photo-1",
      inspectionClientUuid: draft?.clientUuid ?? "",
      vehicleId: cell.vehicleId,
      positionId: cell.positionId,
      capturedAt: "2026-12-07T08:00:00.000Z",
      bytes: new Uint8Array([0xff, 0xd8, 0xff]).buffer,
      sizeBytes: 3,
      fleetNumber: null,
      driverSubject: DRIVER,
      legacy: false,
      state: "held",
      addedAt: 1,
      attempts: 0,
      nextAttemptAt: 0,
      lastStatus: null,
      lastCode: null,
    });
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    await user.click(screen.getByRole("button", { name: /submit inspection/i }));

    expect(await screen.findByRole("status")).toHaveTextContent(/sent|recorded/i);
    await vi.waitFor(() => expect(calls).toContain("PUT"));
    expect(calls.indexOf("PUT")).toBeGreaterThan(calls.indexOf("POST"));
    releasePut(new Response(JSON.stringify({ photoId: "x" }), { status: 201 }));
    await vi.waitFor(async () => expect(await photoTable().count()).toBe(0));
  });

  it("presents a duplicate-window refusal without losing the inspection", async () => {
    const user = newUser();
    stubApi(409, [context], "TY003");
    renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    await user.click(screen.getByRole("button", { name: /submit inspection/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/already inspected/i);
    expect(await db.table("outbox").count()).toBe(1);
  });

  it("does not blame the duplicate window for an unrelated conflict", async () => {
    const user = newUser();
    stubApi(409, [context], "conflict");
    renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    await user.click(screen.getByRole("button", { name: /submit inspection/i }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/could not accept/i);
    expect(alert).not.toHaveTextContent(/already inspected/i);
    expect(await db.table("outbox").count()).toBe(1);
  });

  it("keeps the entered treads when an in-progress inspection is remounted", async () => {
    const user = newUser();
    stubApi();
    const { unmount } = renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    unmount();

    renderFlow();
    await user.click(await screen.findByRole("button", { name: /^Position 1,/ }));
    expect(within(screen.getByLabelText(/Tread reading 1 of 3/)).getByText("13")).toBeVisible();
  });

  it("reads a resumed draft's units through the draft's own startedAt", async () => {
    const startedAt = "2026-10-22T06:00:00.000Z";
    await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v1",
      taskId: null,
      startedAt,
      fleetNumber: "BAC039SP",
      combinationId: "c1",
      observedMemberVehicleIds: ["v1", "v2"],
    });
    const api = stubApi(201, [rigMotive, trailer]);
    renderFlow();

    await screen.findAllByRole("button", { name: /, BAC711TR, / });
    const reads = contextReads(api);
    expect(reads.map((u) => u.split("?")[0]).sort()).toEqual([
      "/api/capture/vehicles/v1",
      "/api/capture/vehicles/v2",
    ]);
    for (const u of reads) expect(u).toContain(`?startedAt=${encodeURIComponent(startedAt)}`);
  });

  it.each([
    ["a solo unit", [context], /^Position 1,/],
    ["a rig", [rigMotive, trailer], /, BAC711TR, /],
  ])(
    "remounts %s offline on the cached context",
    async (_name, served, cell) => {
      const user = newUser();
      stubApi(201, served);
      const client = testQueryClient();
      const mount = () => renderFlow({ client });

      const first = mount();
      await user.click(await screen.findByRole("button", { name: /start inspection/i }));
      await screen.findAllByRole("button", { name: cell });
      first.unmount();

      onlineManager.setOnline(false);
      try {
        mount();
        await screen.findAllByRole("button", { name: cell });
        expect(screen.queryByText("Loading…")).toBeNull();
      } finally {
        onlineManager.setOnline(true);
      }
    },
    20000,
  );

  it("reads a fresh capture's unit at now", async () => {
    const api = stubApi();
    renderFlow();

    await screen.findByRole("button", { name: /start inspection/i });
    expect(contextReads(api)).toEqual(["/api/capture/vehicles/v1"]);
  });

  it("asks for nothing until the draft has loaded", async () => {
    const api = stubApi();
    let release: (v: undefined) => void = () => undefined;
    const held = new Promise<undefined>((resolve) => (release = resolve));
    const get = vi.spyOn(db.drafts, "get").mockReturnValue(held as never);
    renderFlow();

    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(contextReads(api)).toEqual([]);
    release(undefined);
    await screen.findByRole("button", { name: /start inspection/i });
    expect(contextReads(api)).toEqual(["/api/capture/vehicles/v1"]);
  });

  it("makes no further read after Start, and captures with the network gone", async () => {
    const user = newUser();
    const api = stubApi();
    renderFlow();

    await screen.findByRole("button", { name: /start inspection/i });
    api.mockImplementation(() => Promise.reject(new TypeError("Failed to fetch")));
    await user.click(screen.getByRole("button", { name: /start inspection/i }));

    expect(await screen.findByRole("button", { name: /^Position 1,/ })).toBeInTheDocument();
    expect(screen.queryByText("Loading…")).toBeNull();
    expect(contextReads(api)).toEqual(["/api/capture/vehicles/v1"]);
  });

  it("resumes straight into the position that was half-entered", async () => {
    const user = newUser();
    stubApi(201, [twoPositions]);
    const { unmount } = renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await user.click(await screen.findByRole("button", { name: /^Position 2,/ }));
    await user.click(screen.getByRole("button", { name: "9" }));
    await waitFor(async () =>
      expect((await loadDraft())?.positions[cellKey("v1", "p2")]?.treads[0]).toBe(9),
    );
    unmount();

    renderFlow();
    const sheet = await screen.findByRole("region", { name: "Position 2" });
    expect(sheet).toBeInTheDocument();
    expect(screen.getByLabelText(/Tread reading 2 of 3/)).toHaveAttribute("aria-current", "true");
  });

  it.each([
    ["starts the position again, and says why, when another tyre is there", "t9", "–", 1],
    ["keeps the reading of the same tyre", "t1", "9", 0],
  ])("after a reload it %s", async (_, tyreNow, tread, words) => {
    const user = newUser();
    const fitted = (tyreId: string): CaptureContext => ({
      ...twoPositions,
      positions: twoPositions.positions.map((p) => (p.id === "p2" ? { ...p, tyreId } : p)),
    });
    const kept = async () => (await loadDraft())?.positions[cellKey("v1", "p2")];
    stubApi(201, [fitted("t1")]);
    const { unmount } = renderFlow();
    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await user.click(await screen.findByRole("button", { name: /^Position 2,/ }));
    await user.click(screen.getByRole("button", { name: "9" }));
    await waitFor(async () => expect((await kept())?.treads[0]).toBe(9));
    unmount();

    stubApi(201, [fitted(tyreNow)]);
    renderFlow();
    const sheet = await screen.findByRole("region", { name: "Position 2" });
    expect(screen.getByLabelText(/Tread reading 1 of 3/)).toHaveTextContent(tread);
    expect(within(sheet).queryAllByText(/^The tyre here has changed/)).toHaveLength(words);

    await user.click(within(sheet).getByRole("button", { name: "Close" }));
    expect(await kept()).toMatchObject({ tyreId: "t1", treads: [9, null, null] });
    await user.click(screen.getByRole("button", { name: /^Position 2,/ }));
    await user.click(screen.getByLabelText(/Tread reading 1 of 3/));
    await user.click(screen.getByRole("button", { name: "8" }));
    await waitFor(async () =>
      expect(await kept()).toMatchObject({ tyreId: tyreNow, treads: [8, null, null] }),
    );
    expect(screen.queryAllByText(/^The tyre here has changed/)).toHaveLength(words);
  });

  it("opens a tyre from its review row", async () => {
    const user = newUser();
    stubObjectUrls();
    stubApi(201, [twoPositions]);
    renderFlow();
    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    const draft = await loadDraft();
    await photoTable().add(
      heldPhoto({
        inspectionClientUuid: draft?.clientUuid ?? "",
        vehicleId: "v1",
        positionId: "p2",
      }),
    );
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    await user.click(await screen.findByRole("button", { name: /photo will not be sent/ }));
    expect(await screen.findByRole("region", { name: "Position 2" })).toBeInTheDocument();
  });

  it("keeps the review's comment and defect report when the driver leaves the review, and sends them", async () => {
    const user = newUser();
    stubObjectUrls();
    const api = stubApi(201, [twoPositions]);
    renderFlow();
    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    const draft = await loadDraft();
    await photoTable().add(
      heldPhoto({
        inspectionClientUuid: draft?.clientUuid ?? "",
        vehicleId: "v1",
        positionId: "p2",
      }),
    );
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    await user.type(screen.getByRole("textbox", { name: /comments about the tyres/i }), "Worn");
    await user.type(
      screen.getByRole("textbox", { name: /anything else wrong/i }),
      "Mirror cracked",
    );
    await user.click(await screen.findByRole("button", { name: /photo will not be sent/ }));
    await user.click(await screen.findByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    expect(screen.getByRole("textbox", { name: /comments about the tyres/i })).toHaveValue("Worn");
    expect(screen.getByRole("textbox", { name: /anything else wrong/i })).toHaveValue(
      "Mirror cracked",
    );
    await user.click(screen.getByRole("button", { name: /back to the vehicle/i }));
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    await user.click(screen.getByRole("button", { name: /submit inspection/i }));
    await screen.findByRole("status");
    const posted = api.mock.calls.find(([, init]) => init?.method === "POST")?.[1];
    expect(JSON.parse(String(posted?.body))).toMatchObject({
      comment: "Worn",
      defect_report: "Mirror cracked",
    });
  }, 15000);

  it("marks the open position on the diagram and no other", async () => {
    const user = newUser();
    stubApi(201, [twoPositions]);
    renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await user.click(await screen.findByRole("button", { name: /^Position 1,/ }));

    const cells = Array.from(document.querySelectorAll<HTMLElement>("[data-position-id]"));
    expect(cells).toHaveLength(2);
    expect(
      cells.filter((c) => c.dataset.active === "true").map((c) => c.dataset.positionId),
    ).toEqual(["p1"]);
  });

  it("leaves nothing the open sheet covers able to take focus, and frees it on close", async () => {
    const user = newUser();
    stubApi();
    const shellBar = document.body.appendChild(document.createElement("button"));
    shellBar.textContent = "Back";
    try {
      renderFlow();
      await user.click(await screen.findByRole("button", { name: /start inspection/i }));
      await user.click(await screen.findByRole("button", { name: /^Position 1,/ }));

      const layer = document.querySelector(".cap-sheet-layer");
      expect(layer).not.toBeNull();
      const focusable = Array.from(
        document.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea"),
      );
      const outside = focusable.filter((el) => !layer?.contains(el));
      expect(outside.map((el) => el.textContent)).toContain("Discard this inspection");
      expect(outside).toContain(shellBar);
      expect(outside.filter((el) => el.closest("[inert]") === null)).toEqual([]);
      expect(focusable.filter((el) => layer?.contains(el) && el.closest("[inert]"))).toEqual([]);

      await user.click(screen.getByRole("button", { name: "Close" }));
      await waitFor(() => expect(document.querySelector(".cap-sheet-layer")).toBeNull());
      expect(document.querySelectorAll("[inert]")).toHaveLength(0);
    } finally {
      shellBar.remove();
    }
  });

  it("counts every unit on the rig in the completeness it reports", async () => {
    const user = newUser();
    const api = stubApi(201, [rigMotive, trailer]);
    renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    expect(screen.getByText(/1 of 3 positions done/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /submit inspection/i }));
    await screen.findByRole("status");

    const posted = api.mock.calls.find(([, init]) => init?.method === "POST")?.[1];
    const body = JSON.parse(String(posted?.body)) as {
      completeness_pct: number;
      readings: unknown[];
    };
    expect(body.readings).toHaveLength(1);
    expect(body.completeness_pct).toBe(33);
  });

  it("sends the rig the driver confirmed, motive unit included", async () => {
    const user = newUser();
    const api = stubApi(201, [rigMotive, trailer]);
    renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    await user.click(screen.getByRole("button", { name: /submit inspection/i }));
    await screen.findByRole("heading", { name: "Inspection sent" });

    const posted = api.mock.calls.find(([, init]) => init?.method === "POST")?.[1];
    const body = JSON.parse(String(posted?.body)) as {
      combination_id: string | null;
      observed_member_vehicle_ids: string[];
    };
    expect(body.combination_id).toBe("c1");
    expect(body.observed_member_vehicle_ids).toEqual(["v1", "v2"]);
  });

  it("opens the next outstanding position on the next unit rather than stepping over it", async () => {
    const user = newUser();
    stubApi(201, [rigMotive, trailer]);
    renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);

    const sheet = await screen.findByRole("region", { name: "Position 2" });
    expect(sheet).toHaveTextContent("BAC711TR");
    expect(screen.getByLabelText("Pressure")).toHaveTextContent("–");
  });

  it("never says legal, roadworthy, statutory or minimum to a driver, on any screen", async () => {
    const user = newUser();
    stubApi(201);
    const { container } = renderFlow();

    await screen.findByRole("button", { name: /start inspection/i });
    expectNothingForbiddenSpoken(container, /start inspection/);

    await user.click(screen.getByRole("button", { name: /start inspection/i }));
    await screen.findByRole("button", { name: /^Position 1,/ });
    expectNothingForbiddenSpoken(container, /position 1/);

    await capturePosition(user);
    expectNothingForbiddenSpoken(container, /review and submit/);

    await user.click(screen.getByRole("button", { name: /^Position 1,/ }));
    expectNothingForbiddenSpoken(container, /tread reading 1 of 3/);
    await user.click(screen.getByRole("button", { name: "Close" }));

    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    expectNothingForbiddenSpoken(container, /submit inspection/);

    await user.click(screen.getByRole("button", { name: /submit inspection/i }));
    await screen.findByRole("status");
    expectNothingForbiddenSpoken(container, /inspection sent/);
  });

  it("refuses to start when the device cannot store anything, and names a way out", async () => {
    stubApi(201);
    vi.spyOn(db.drafts, "get").mockRejectedValue(new Error("storage blocked"));
    renderFlow();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/cannot be started/i);
    expect(alert).not.toHaveTextContent(/keep the app open/i);
    expect(screen.getByRole("button", { name: /recheck storage/i })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /start inspection/i })).toBeDisabled();
  });

  it("starts working again when storage returns and the driver retries", async () => {
    const user = newUser();
    stubApi(201);
    const blocked = vi.spyOn(db.drafts, "get").mockRejectedValue(new Error("storage blocked"));
    renderFlow();
    const alert = await screen.findByRole("alert");
    const recheck = screen.getByRole("button", { name: /recheck storage/i });
    expect(alert).not.toContainElement(recheck);

    blocked.mockRestore();
    await user.click(recheck);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /start inspection/i })).toBeEnabled(),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("reads storage again on a retry, and keeps the refusal when the device still blocks it", async () => {
    const user = newUser();
    stubApi(201);
    const blocked = vi.spyOn(db.drafts, "get").mockRejectedValue(new Error("storage blocked"));
    renderFlow();
    expect(await screen.findByRole("button", { name: /start inspection/i })).toBeDisabled();
    expect(blocked).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /recheck storage/i }));

    await waitFor(() => expect(blocked).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("button", { name: /start inspection/i })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent(/cannot be started/i);
  });

  it("refuses to start when the draft itself cannot be written", async () => {
    const user = newUser();
    stubApi(201);
    vi.spyOn(db.drafts, "put").mockRejectedValue(new Error("storage blocked"));
    renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/cannot be started/i);
    expect(screen.getByRole("button", { name: /start inspection/i })).toBeDisabled();
  });

  it("writes the odometer with the inspection, so no later failure can part them", async () => {
    const user = newUser();
    stubApi(201);
    const put = db.drafts.put.bind(db.drafts);
    vi.spyOn(db.drafts, "put")
      .mockImplementationOnce(put)
      .mockRejectedValue(new Error("storage blocked"));
    renderFlow();

    for (const digit of "412200") {
      await user.click(await screen.findByRole("button", { name: digit }));
    }
    await user.click(screen.getByRole("button", { name: /start inspection/i }));

    expect(await screen.findByRole("heading", { name: "0 of 1 done" })).toBeInTheDocument();
    expect((await loadDraft())?.odometerKm).toBe(412200);
  }, 15000);

  it("leaves no inspection behind when the write at Start fails", async () => {
    const user = newUser();
    stubApi(201);
    vi.spyOn(db.drafts, "put").mockRejectedValueOnce(new Error("storage blocked"));
    renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/cannot be started/i);
    expect(await loadDraft()).toBeUndefined();
  });

  it("names each retry by what it retries when storage and the context fetch both fail", async () => {
    stubApi(201, []);
    vi.spyOn(db.drafts, "get").mockRejectedValue(new Error("storage blocked"));
    renderFlow();

    const reloadVehicle = await screen.findByRole("button", { name: /reload vehicle/i });
    const recheckStorage = await screen.findByRole("button", { name: /recheck storage/i });
    expect(reloadVehicle.textContent).not.toBe(recheckStorage.textContent);
  });

  it("says so on the review screen when the submit cannot be written", async () => {
    const user = newUser();
    stubApi(201);
    renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    await user.click(screen.getByRole("button", { name: /review and submit/i }));

    vi.spyOn(db.drafts, "put").mockRejectedValue(new Error("storage blocked"));
    await user.click(screen.getByRole("button", { name: /submit inspection/i }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/keep the app open/i);
    expect(alert).not.toHaveTextContent(/cannot be started/i);
    expect(screen.queryByRole("button", { name: /recheck storage/i })).toBeNull();
    expect(screen.getByRole("button", { name: /submit inspection/i })).toBeEnabled();
    expect(screen.getByRole("textbox", { name: /anything else wrong/i })).toBeEnabled();
    expect(screen.getByRole("button", { name: /back to the vehicle/i })).toBeEnabled();
  });

  it("bands a tread-complete position with no pressure, and counts it done", async () => {
    const user = newUser();
    stubApi(201);
    renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await user.click(await screen.findByRole("button", { name: /^Position 1,/ }));

    for (const d of ["3", "3"]) {
      await user.click(screen.getByRole("button", { name: d }));
      await user.click(screen.getByRole("button", { name: /next ›/i }));
    }
    await user.click(screen.getByRole("button", { name: "4" }));
    await waitFor(() =>
      expect(screen.getByLabelText("Pressure")).toHaveAttribute("aria-current", "true"),
    );
    expect(screen.getByLabelText("Pressure")).toHaveTextContent("–");
    await user.click(screen.getByRole("button", { name: "Close" }));

    expect(
      await screen.findByRole("button", { name: "Position 1, BAC039SP, Report, axle 1, left" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "1 of 1 done" })).toBeInTheDocument();
  });

  it("keeps a refused inspection queued rather than discarding it", async () => {
    const user = newUser();
    stubApi(409);
    renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    await user.click(screen.getByRole("button", { name: /submit inspection/i }));
    await screen.findByRole("alert");

    const [entry] = await listOutbox();
    expect(entry.state).toBe("failed");
    expect(entry.payload.readings).toHaveLength(1);
    expect(entry.payload.readings[0].treads).toEqual([13, 13, 14]);
  });

  it("lets a driver discard the other vehicle's inspection and start this one", async () => {
    const user = newUser();
    stubApi();
    await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v-wrong",
      taskId: null,
      startedAt: new Date().toISOString(),
      fleetNumber: "BAC711TR",
    });
    const { container } = renderFlow();

    expect(await screen.findByRole("alert")).toHaveTextContent(/another vehicle/i);
    await user.click(screen.getByRole("button", { name: /discard it/i }));
    expect(screen.getByRole("group", { name: /BAC711TR/ })).toHaveTextContent(
      /no positions captured|0 captured positions/i,
    );
    await user.click(screen.getByRole("button", { name: "Discard" }));

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    expect((await loadDraft())?.vehicleId).toBe("v1");
    expectNothingForbiddenSpoken(container, /discard/i);
  });

  it("names the vehicle and the positions lost before discarding from the capture screen", async () => {
    const user = newUser();
    stubApi();
    renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    await user.click(screen.getByRole("button", { name: /discard this inspection/i }));
    const panel = screen.getByRole("group", { name: /BAC039SP/ });
    expect(panel).toHaveTextContent(/1 captured position\b/);

    await user.click(screen.getByRole("button", { name: "Keep it" }));
    expect((await loadDraft())?.vehicleId).toBe("v1");
    expect(screen.getByRole("heading", { name: /1 of 1 done/ })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /discard this inspection/i }));
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(await screen.findByRole("button", { name: /start inspection/i })).toBeInTheDocument();
    expect(await loadDraft()).toBeUndefined();
  });

  it("names a lost absent-spare mark when the draft has no captured positions", async () => {
    const user = newUser();
    stubApi(201, [spareOnly]);
    await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v1",
      taskId: null,
      startedAt: new Date().toISOString(),
      fleetNumber: "BAC039SP",
    });
    await markSpareAbsent("v1", "s1");
    renderFlow();

    await user.click(await screen.findByRole("button", { name: /discard this inspection/i }));
    const panel = screen.getByRole("group", { name: /BAC039SP/ });
    expect(panel).toHaveTextContent(/1 "No spare" mark will be lost\./);
    expect(panel).not.toHaveTextContent(/captured position/);
  });

  it("reports a unit done when its spare is marked absent, and sends the observation", async () => {
    const user = newUser();
    const api = stubApi(201, [withSpare]);
    const { container } = renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    await user.click(await screen.findByRole("button", { name: /no spare on this unit/i }));

    expect(await screen.findByRole("heading", { name: /1 of 1 done/ })).toBeInTheDocument();
    expectNothingForbiddenSpoken(container, /1 of 1 done/);
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    await user.click(screen.getByRole("button", { name: /submit inspection/i }));
    await screen.findByRole("status");

    const posted = api.mock.calls.find(([, init]) => init?.method === "POST")?.[1];
    const body = JSON.parse(String(posted?.body)) as {
      completeness_pct: number;
      absent_spares: { vehicle_id: string; position_id: string }[];
    };
    expect(body.completeness_pct).toBe(100);
    expect(body.absent_spares).toEqual([{ vehicle_id: "v1", position_id: "s1" }]);
  });

  it("keeps a spare's absent mark through a tap on the tyre toggle", async () => {
    const user = newUser();
    const api = stubApi(201, [withSpare]);
    renderFlow();
    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    await user.click(await screen.findByRole("button", { name: /no spare on this unit/i }));
    await user.click(await screen.findByRole("button", { name: /^Spare/ }));
    await user.click(screen.getByRole("button", { name: "Not the tyre I expected" }));
    await user.click(screen.getByLabelText("Tread reading 1 of 3"));
    await user.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(async () =>
      expect((await loadDraft())?.positions[cellKey("v1", "s1")]?.tyreDiffers).toBe(true),
    );
    expect((await loadDraft())?.absentSpares).toEqual([{ vehicleId: "v1", positionId: "s1" }]);
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    await user.click(screen.getByRole("button", { name: /submit inspection/i }));
    await screen.findByRole("status");
    const posted = api.mock.calls.find(([, init]) => init?.method === "POST")?.[1];
    expect(JSON.parse(String(posted?.body))).toMatchObject({
      absent_spares: [{ vehicle_id: "v1", position_id: "s1" }],
    });
  }, 15000);

  it("renders no spare cell for a tenant that does not capture spares", async () => {
    const user = newUser();
    stubApi(201, [{ ...withSpare, config: { ...withSpare.config, captureSpares: false } }]);
    const { container } = renderFlow();
    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    expect(await screen.findByRole("heading", { name: /0 of 1 done/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Spare/ })).toBeNull();
    expectNothingForbiddenSpoken(container, /0 of 1 done/);
  });
});

describe("sign-in inside capture", () => {
  it("refuses to start without a known driver and asks for a sign-in", async () => {
    clearDevActorId();
    stubApi();
    const user = newUser();
    renderFlow();
    await user.click(await screen.findByRole("button", { name: /start inspection/i }));

    expect(await screen.findByText("Sign in before you start an inspection.")).toBeInTheDocument();
    expect(await loadDraft()).toBeUndefined();
    expect(screen.queryByText(/not letting the app save/)).toBeNull();
  });

  it("says to sign in, not to find signal, when loading the vehicle answers 401", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: false,
          status: 401,
          json: () => Promise.resolve({ code: "unauthorized", message: "x" }),
          text: () => Promise.resolve(JSON.stringify({ code: "unauthorized", message: "x" })),
        }),
      ),
    );
    renderFlow();
    expect(await screen.findByText("Sign in to load this vehicle.")).toBeInTheDocument();
    expect(screen.queryByText(/Find signal/)).toBeNull();
  });

  it("does not resume a draft another driver started, and discards nothing", async () => {
    await startDraft({
      driverSubject: "oid-other",
      vehicleId: "v1",
      taskId: null,
      startedAt: "2026-09-30T06:00:00Z",
    });
    stubApi();
    renderFlow();

    expect(
      await screen.findByText(/Another driver has an inspection open on this phone/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /start inspection|discard/i })).toBeNull();
    expect(screen.getByRole("link", { name: "My inspections" })).toHaveAttribute("href", "/my");
    expect((await loadDraft())?.driverSubject).toBe("oid-other");
  });
});

const SETTING_MISSING =
  "Your fleet is missing a setting that inspections need. Ask your fleet office to call support.";
const NO_SUCH_STEP =
  "This app cannot enter treads in the step your fleet has set. Ask your fleet office to change it.";

describe("a vehicle that does not load", () => {
  const failEveryRead = (status: number, code: string) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.resolve(respond(status, { code, message: "x" }))),
    );

  function failMemberReads(status: number, code: string) {
    const fetch = vi.fn((url: string) =>
      Promise.resolve(
        url.split("?")[0].endsWith("/v1")
          ? respond(200, rigMotive)
          : respond(status, { code, message: "x" }),
      ),
    );
    vi.stubGlobal("fetch", fetch);
    return fetch;
  }

  it.each([
    [
      "forbidden",
      "You do not have permission to inspect this vehicle. Ask your fleet office to check you are assigned to it.",
    ],
    ["tenant_inactive", "This company's account is not active. Contact your fleet office."],
    ["not_provisioned", "Ask your fleet office to set up your account."],
  ])("says why a 403 %s refuses it, with nothing to reload", async (code, sentence) => {
    failEveryRead(403, code);
    renderFlow();

    expect((await screen.findByRole("alert")).textContent).toBe(sentence);
    expect(screen.queryByRole("button", { name: /reload vehicle/i })).toBeNull();
    expect(screen.queryByText(/Find signal/)).toBeNull();
    expect(screen.getByRole("link", { name: "My inspections" })).toHaveAttribute("href", "/my");
  });

  it("offers no Start on a tread step the keypad does not have", async () => {
    const fetch = vi.fn(() =>
      Promise.resolve(
        respond(200, { ...context, config: { ...context.config, treadGranularityMm: 0.25 } }),
      ),
    );
    vi.stubGlobal("fetch", fetch);
    renderFlow();

    expect(await screen.findByRole("button", { name: "Reload vehicle" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /start inspection/i })).toBeNull();
    expect(screen.getByRole("alert").textContent).toBe(NO_SUCH_STEP);
  });

  it("says a setting is missing, not to find signal, when the fleet has no value for one", async () => {
    failEveryRead(422, "TY005");
    renderFlow();

    expect((await screen.findByRole("alert")).textContent).toBe(SETTING_MISSING);
    expect(screen.getByRole("button", { name: "Reload vehicle" })).toBeInTheDocument();
  });

  it("says the same for a rig member's missing setting", async () => {
    failMemberReads(422, "TY005");
    renderFlow();

    await newUser().click(await screen.findByRole("button", { name: /start inspection/i }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      `${SETTING_MISSING} Your readings are saved.`,
    );
    expect(screen.getByRole("button", { name: "Reload rig" })).toBeInTheDocument();
  });

  it("says why a rig member's 403 refuses it, not signal", async () => {
    failMemberReads(403, "forbidden");
    renderFlow();

    await newUser().click(await screen.findByRole("button", { name: /start inspection/i }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "You do not have permission to inspect a unit on this rig. Ask your fleet office to check you are assigned to it. Your readings are saved.",
    );
    expect(screen.queryByText(/Find signal/)).toBeNull();
    expect(screen.getByRole("link", { name: "My inspections" })).toHaveAttribute("href", "/my");
  });

  it("says to sign in, not to find signal, when a rig member answers 401", async () => {
    failMemberReads(401, "unauthorized");
    renderFlow();

    await newUser().click(await screen.findByRole("button", { name: /start inspection/i }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Sign in to load the rest of the rig. Your readings are saved.",
    );
    expect(screen.getByRole("button", { name: "Reload rig" })).toBeInTheDocument();
  });

  it("shows the start screen while a rig member first loads", async () => {
    const hang = new Promise<Response>((resolve) => void resolve);
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) =>
        url.split("?")[0].endsWith("/v1") ? Promise.resolve(respond(200, rigMotive)) : hang,
      ),
    );
    renderFlow();

    expect(await screen.findByRole("button", { name: /start inspection/i })).toBeInTheDocument();
  });

  it("reloads a rig member that failed with a 500", async () => {
    const user = newUser();
    const fetch = failMemberReads(500, "internal");
    renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Could not load the rest of the rig. Find signal and try again. Your readings are saved.",
    );

    fetch.mockImplementation((url: string) =>
      Promise.resolve(respond(200, url.split("?")[0].endsWith("/v1") ? rigMotive : trailer)),
    );
    await user.click(screen.getByRole("button", { name: "Reload rig" }));

    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it.each([
    ["a 500", () => failEveryRead(500, "internal")],
    [
      "a network fault",
      () => vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch"))),
    ],
    ["a sign-in that was not renewed", () => failEveryRead(503, "not_renewed")],
  ])("keeps the signal line and the reload for %s", async (_, fail) => {
    fail();
    renderFlow();

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Could not load this vehicle. Find signal and try again.",
    );
    expect(screen.getByRole("button", { name: "Reload vehicle" })).toBeInTheDocument();
  });

  describe("when sign-in is unavailable", () => {
    const UNAVAILABLE = "Sign-in is unavailable right now. Try again shortly.";

    async function triesAgainInPlace(): Promise<void> {
      vi.mocked(allowFreshTokenAgain).mockClear();
      stubApi(201, [rigMotive, trailer]);
      await newUser().click(screen.getByRole("button", { name: "Try again" }));
      expect(allowFreshTokenAgain).toHaveBeenCalledOnce();
    }

    it("says so, and one press asks for the vehicle again without loading the app again", async () => {
      failEveryRead(503, "auth_unavailable");
      renderFlow();

      expect((await screen.findByRole("alert")).textContent).toBe(UNAVAILABLE);
      expect(screen.queryByRole("button", { name: "Reload vehicle" })).toBeNull();
      await triesAgainInPlace();
      expect(await screen.findByRole("button", { name: /start inspection/i })).toBeEnabled();
    });

    it("does the same for a rig member, and the inspection goes on", async () => {
      failMemberReads(503, "auth_unavailable");
      renderFlow();
      await newUser().click(await screen.findByRole("button", { name: /start inspection/i }));

      expect((await screen.findByRole("alert")).textContent).toBe(
        `${UNAVAILABLE} Your readings are saved.`,
      );
      expect(screen.queryByRole("button", { name: "Reload rig" })).toBeNull();
      await triesAgainInPlace();
      expect(await screen.findAllByRole("button", { name: /^Position 1,/ })).not.toHaveLength(0);
    });

    it("does the same beside an older copy", async () => {
      failEveryRead(503, "auth_unavailable");
      renderFlow({ client: cachedAt(dayAgo()) });

      const notice = await screen.findByRole("status");
      expect(notice).toHaveTextContent(UNAVAILABLE);
      await triesAgainInPlace();
      await waitFor(() => expect(notice).not.toBeInTheDocument());
    });
  });
});

const cachedAt = (
  updatedAt: number,
  units: CaptureContext[] = [{ ...context, lastOdometerAgeDays: 1 }],
) => {
  const client = testQueryClient();
  for (const u of units) {
    client.setQueryData(captureContextKey(u.vehicleId), u, { updatedAt });
  }
  return client;
};
const dayAgo = () => Date.now() - 86_400_000;

const renewedWithStricterThreshold: CaptureContext = {
  ...context,
  fleetNumber: "RENEWED",
  config: { ...context.config, removalThresholdMm: 20 },
};

const waitForCachedContext = (
  client: QueryClient,
  id: string,
  check: (c: CaptureContext) => boolean,
) =>
  waitFor(() => {
    const cached = client.getQueryData<CaptureContext>(captureContextKey(id));
    expect(cached !== undefined && check(cached)).toBe(true);
  });

const heldOnScreen = () => {
  expect(screen.queryByText("Loading…")).toBeNull();
  expect(screen.getAllByText("BAC039SP")).not.toHaveLength(0);
  expect(screen.queryAllByText(/RENEWED/)).toHaveLength(0);
};

function serveHoldingReplyFor(open: string, answered: CaptureContext[] = []) {
  let answer: (c: CaptureContext) => void = () => undefined;
  const pending = new Promise<CaptureContext>((resolve) => (answer = resolve));
  const byId = new Map(answered.map((c) => [c.vehicleId, c]));
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      const id = url.split("?")[0].split("/").pop() ?? "";
      const reply = id === open ? pending : Promise.resolve(byId.get(id));
      return reply.then((c) => ({ ok: true, status: 200, json: () => Promise.resolve(c) }));
    }),
  );
  return (c: CaptureContext) => answer(c);
}
async function typeInto(user: UserEvent, digits: string[], next: string) {
  for (const d of digits) await user.click(screen.getByRole("button", { name: d }));
  await waitFor(() => expect(screen.getByLabelText(next)).toHaveAttribute("aria-current", "true"));
}
const inFlight = (client: QueryClient, id: string) =>
  waitFor(() => expect(client.getQueryState(captureContextKey(id))?.fetchStatus).toBe("fetching"));

describe("a vehicle loaded on an earlier day", () => {
  const askedForV1 = (api: ReturnType<typeof stubApi>) =>
    api.mock.calls.some(([url]) => url.split("?")[0].endsWith("/vehicles/v1"));

  it("is loaded again when a capture opens on a later day", async () => {
    const api = stubApi(201, [{ ...context, lastOdometerAgeDays: 2 }]);
    renderFlow({
      client: cachedAt(Date.now() - 86_400_000),
    });

    expect(await screen.findByText("Last reading 412,180 km, 2 days ago")).toBeInTheDocument();
    expect(askedForV1(api)).toBe(true);
  });

  it("is read from the cache on the day it was loaded", async () => {
    const api = stubApi(201, [{ ...context, lastOdometerAgeDays: 2 }]);
    renderFlow({
      client: cachedAt(Date.now()),
    });

    expect(await screen.findByText("Last reading 412,180 km, 1 day ago")).toBeInTheDocument();
    expect(askedForV1(api)).toBe(false);
  });

  it("is kept offline", async () => {
    stubApi(201, [{ ...context, lastOdometerAgeDays: 2 }]);
    onlineManager.setOnline(false);
    try {
      renderFlow({
        client: cachedAt(Date.now() - 86_400_000),
      });
      expect(await screen.findByText("Last reading 412,180 km, 1 day ago")).toBeInTheDocument();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it("keeps the earlier day's copy when the renewal fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    renderFlow({
      client: cachedAt(Date.now() - 86_400_000),
    });

    expect(await screen.findByText("Last reading 412,180 km, 1 day ago")).toBeInTheDocument();
    expect(screen.queryByText(/Could not load/)).toBeNull();
  });

  it("carries a resumed draft on the copy when the fetch fails", async () => {
    await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v1",
      taskId: null,
      startedAt: new Date(Date.now() - 86_400_000).toISOString(),
    });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    renderFlow({
      client: cachedAt(Date.now() - 86_400_000),
    });

    expect(await screen.findAllByRole("button", { name: /^Position 1,/ })).not.toHaveLength(0);
    expect(screen.queryByText(/Could not load/)).toBeNull();
  });

  it("is loaded again on focus once the day has turned", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      stubApi(201, [{ ...context, lastOdometerAgeDays: 2 }]);
      renderFlow({
        client: cachedAt(Date.now()),
      });
      expect(await screen.findByText("Last reading 412,180 km, 1 day ago")).toBeInTheDocument();

      vi.setSystemTime(Date.now() + 86_400_000);
      act(() => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      });

      expect(await screen.findByText("Last reading 412,180 km, 2 days ago")).toBeInTheDocument();
    } finally {
      focusManager.setFocused(undefined);
      vi.useRealTimers();
    }
  });

  const focus = () =>
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
  const reads = (api: { mock: { calls: unknown[][] } }) =>
    api.mock.calls.filter(([url, init]) => {
      const method = (init as { method?: string } | undefined)?.method;
      return (method === undefined || method === "GET") && String(url).includes("/vehicles/v1");
    }).length;

  it("keeps the start form and its digits while it is loaded again, and starts only once it has landed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const user = newUser();
      stubApi();
      const client = cachedAt(Date.now());
      renderFlow({ client });
      await startButton();
      for (const d of "412500") await user.click(screen.getByRole("button", { name: d }));
      const answer = serveHoldingReplyFor("v1");

      vi.setSystemTime(Date.now() + 86_400_000);
      focus();
      await inFlight(client, "v1");
      expect(screen.getByText("412,500", { selector: "p" })).toBeInTheDocument();
      await user.click(await startButton());
      await user.click(screen.getByRole("button", { name: "Done ›" }));
      expect(await loadDraft()).toBeUndefined();

      answer({ ...context, lastOdometerKm: 412400 });
      expect(await screen.findByText("Last reading 412,400 km")).toBeInTheDocument();
      await user.click(await startButton());
      await walkAround();
      expect((await loadDraft())?.odometerKm).toBe(412500);
    } finally {
      focusManager.setFocused(undefined);
      vi.useRealTimers();
    }
  });

  it("keeps a fresh capture's walk-around through a focus once the day has turned", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const user = newUser();
      stubApi();
      const client = cachedAt(Date.now());
      renderFlow({ client });
      await user.click(await screen.findByRole("button", { name: /start inspection/i }));
      await user.click(await screen.findByRole("button", { name: /^Position 1,/ }));
      await user.click(screen.getByRole("button", { name: "1" }));
      const answer = serveHoldingReplyFor("v1");

      vi.setSystemTime(Date.now() + 86_400_000);
      focus();
      await inFlight(client, "v1");
      await typeInto(user, ["3"], "Tread reading 2 of 3");
      expect(screen.queryByText("Loading…")).toBeNull();

      answer(renewedWithStricterThreshold);
      await waitForCachedContext(client, "v1", (c) => c.fleetNumber === "RENEWED");
      await typeInto(user, ["1", "3"], "Tread reading 3 of 3");
      await typeInto(user, ["1", "4"], "Pressure");

      heldOnScreen();
      expect(screen.getByLabelText("Tread reading 1 of 3")).toHaveTextContent("13");
      expect(screen.queryByText(/replacement point/)).toBeNull();
    } finally {
      focusManager.setFocused(undefined);
      vi.useRealTimers();
    }
  });

  it("keeps the walk-around on the copy after a failed start-screen renewal", async () => {
    try {
      const user = newUser();
      const api = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
      vi.stubGlobal("fetch", api);
      const client = cachedAt(dayAgo());
      renderFlow({ client });
      await screen.findByText(/^Could not refresh this vehicle/);
      expect(reads(api)).toBeGreaterThan(0);
      await user.click(await startButton());
      await user.click(await screen.findByRole("button", { name: /^Position 1,/ }));
      await user.click(screen.getByRole("button", { name: "1" }));
      const answer = serveHoldingReplyFor("v1");

      focus();
      await inFlight(client, "v1");
      await typeInto(user, ["3"], "Tread reading 2 of 3");
      expect(screen.queryByText("Loading…")).toBeNull();

      answer(renewedWithStricterThreshold);
      await waitForCachedContext(client, "v1", (c) => c.fleetNumber === "RENEWED");
      await typeInto(user, ["1", "3"], "Tread reading 3 of 3");
      await typeInto(user, ["1", "4"], "Pressure");

      heldOnScreen();
      expect(screen.getByLabelText("Tread reading 1 of 3")).toHaveTextContent("13");
      expect(screen.queryByText(/replacement point/)).toBeNull();
    } finally {
      focusManager.setFocused(undefined);
    }
  });

  it("tries a renewal once when a copy is in hand", async () => {
    const api = vi.fn(() => Promise.reject(new TypeError("Failed to fetch")));
    vi.stubGlobal("fetch", api);
    renderFlow({
      client: cachedAt(Date.now() - 86_400_000),
    });

    expect(await screen.findByText("Last reading 412,180 km, 1 day ago")).toBeInTheDocument();
    expect(api).toHaveBeenCalledTimes(1);
  });

  it("loads a resumed draft's failed read when signal returns", async () => {
    await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v1",
      taskId: null,
      startedAt: new Date(Date.now() - 3_600_000).toISOString(),
    });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    renderFlow();
    expect(await screen.findByRole("button", { name: "Reload vehicle" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/ Your readings are saved\.$/);
    expect(screen.getByRole("link", { name: "My inspections" })).toHaveAttribute("href", "/my");

    stubApi();
    act(() => {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });

    expect(await screen.findAllByRole("button", { name: /^Position 1,/ })).not.toHaveLength(0);
  });
});

describe("a wait that no answer ends", () => {
  const NO_TRUCK = "Could not load this vehicle. Find signal and try again.";
  const NO_TASKS = "Could not load your inspections. Find signal and try again.";
  const NO_RIG =
    "Could not load the rest of the rig. Find signal and try again. Your readings are saved.";
  const cutOff = () => Promise.reject(new TimedOut("request"));

  function servedFrom(served: CaptureContext[], tasks: MyTask[] = []) {
    const client = officeQueryClient();
    stubApi(201, served, null, tasks);
    return client;
  }

  it("says at once that the truck needs signal, and opens it by itself when that is back", async () => {
    const client = servedFrom([context]);
    await offTheNetwork(async () => {
      renderFlow({ client });
      expect(await screen.findByRole("alert", {}, { timeout: 900 })).toHaveTextContent(NO_TRUCK);
    });
    await startButton();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says the same of the driver's tasks", async () => {
    const client = servedFrom([context], [k1]);
    await offTheNetwork(async () => {
      renderScoped("k1", client);
      expect(await screen.findByRole("alert", {}, { timeout: 900 })).toHaveTextContent(NO_TASKS);
      expect(screen.getByRole("link", { name: "My inspections" })).toBeInTheDocument();
    });
    await startButton();
  });

  it("says the same of the rest of the rig, and keeps what the driver started", async () => {
    const user = newUser();
    const client = servedFrom([rigMotive, trailer]);
    client.setQueryData(captureContextKey("v1"), rigMotive);
    await offTheNetwork(async () => {
      renderFlow({ client });
      await user.click(await startButton());
      expect(await screen.findByRole("alert", {}, { timeout: 900 })).toHaveTextContent(NO_RIG);
    });
    await screen.findAllByRole("button", { name: /, BAC711TR, / });
    expect((await loadDraft())?.observedMemberVehicleIds).toEqual(["v1", "v2"]);
  });

  describe("the signal goes after the request was lost", () => {
    async function lostFirst(open: () => void) {
      const answers = globalThis.fetch;
      const lost = vi.fn(() => Promise.reject(new TypeError("Failed to fetch")));
      vi.stubGlobal("fetch", lost);
      open();
      await waitFor(() => expect(lost).toHaveBeenCalled());
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
      expect(screen.queryByRole("alert")).toBeNull();
      act(() => onlineManager.setOnline(false));
      vi.stubGlobal("fetch", answers);
    }
    const signalBack = () => act(() => onlineManager.setOnline(true));
    afterEach(signalBack);

    it("says so of the truck", async () => {
      const client = servedFrom([context]);
      await lostFirst(() => renderFlow({ client }));
      expect(await screen.findByRole("alert", {}, { timeout: 900 })).toHaveTextContent(NO_TRUCK);
      signalBack();
      await startButton();
    });

    it("says so of the driver's tasks", async () => {
      const client = servedFrom([context], [k1]);
      client.setQueryData(captureContextKey("v1"), context);
      await lostFirst(() => renderScoped("k1", client));
      expect(await screen.findByRole("alert", {}, { timeout: 900 })).toHaveTextContent(NO_TASKS);
      signalBack();
      await startButton();
    });

    it("says so of the rest of the rig, and keeps what the driver started", async () => {
      const user = newUser();
      const client = servedFrom([rigMotive, trailer]);
      client.setQueryData(captureContextKey("v1"), rigMotive);
      const answers = globalThis.fetch;
      let lose: (error: Error) => void = () => undefined;
      const request = new Promise<Response>((_, reject) => (lose = reject));
      vi.stubGlobal("fetch", () => request);
      renderFlow({ client });
      await user.click(await startButton());
      lose(new TypeError("Failed to fetch"));
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
      vi.stubGlobal("fetch", answers);
      act(() => onlineManager.setOnline(false));
      expect(await screen.findByRole("alert", {}, { timeout: 900 })).toHaveTextContent(NO_RIG);
      signalBack();
      await screen.findAllByRole("button", { name: /, BAC711TR, / });
    });
  });

  it("says so after the first request that was cut off, while it asks again", async () => {
    const client = officeQueryClient();
    const api = vi.fn(cutOff);
    vi.stubGlobal("fetch", api);
    renderFlow({ client });
    expect(await screen.findByRole("alert", {}, { timeout: 900 })).toHaveTextContent(NO_TRUCK);
    expect(contextReads(api)).toHaveLength(1);
    stubApi();
    await startButton();
  });

  it("Reload asks again although the browser still says that there is no signal", async () => {
    const user = newUser();
    const client = officeQueryClient();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await withoutSignal(async () => {
      renderFlow({ client });
      const reload = await screen.findByRole("button", { name: "Reload vehicle" });
      await waitFor(() =>
        expect(client.getQueryState(captureContextKey("v1"))?.fetchStatus).toBe("paused"),
      );
      stubApi();
      await user.click(reload);
      await startButton();
    });
  });
});

describe("the contexts held at Start", () => {
  const mount = (client: QueryClient) => renderFlow({ client });

  it("holds the contexts at the tap, before the draft write leaves the start screen", async () => {
    const user = newUser();
    stubApi();
    const client = testQueryClient();
    let release: () => void = () => undefined;
    const written = new Promise<void>((resolve) => (release = resolve));
    const put = db.drafts.put.bind(db.drafts);
    vi.spyOn(db.drafts, "put").mockImplementationOnce(((...args: Parameters<typeof put>) =>
      written.then(() => put(...args))) as never);
    mount(client);
    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    stubApi(201, [renewedWithStricterThreshold]);
    await act(() => client.invalidateQueries({ queryKey: ["capture-context"] }));
    await waitForCachedContext(client, "v1", (c) => c.fleetNumber === "RENEWED");
    release();

    await screen.findAllByRole("button", { name: /^Position 1,/ });
    heldOnScreen();
  });

  it("keeps the walk-around on its context when the renewal lands once the signal is back", async () => {
    const user = newUser();
    stubApi(201, [renewedWithStricterThreshold]);
    const client = cachedAt(dayAgo());
    await offTheNetwork(async () => {
      mount(client);
      await user.click(await screen.findByRole("button", { name: /start inspection/i }));
      await user.click(await screen.findByRole("button", { name: /^Position 1,/ }));
      await user.click(screen.getByRole("button", { name: "1" }));
    });
    await waitForCachedContext(client, "v1", (c) => c.fleetNumber === "RENEWED");
    await user.click(screen.getByRole("button", { name: "3" }));

    heldOnScreen();
    expect(screen.getByLabelText("Tread reading 1 of 3")).toHaveTextContent("13");
  });

  it("keeps a rig's trailer on its context when its renewal lands once the signal is back", async () => {
    const user = newUser();
    const answer = serveHoldingReplyFor("v2", [rigMotive]);
    const client = cachedAt(dayAgo(), [rigMotive, trailer]);
    await offTheNetwork(async () => {
      mount(client);
      await user.click(await screen.findByRole("button", { name: /start inspection/i }));
      await screen.findAllByRole("button", { name: /, BAC711TR, / });
    });
    await inFlight(client, "v2");
    expect(screen.queryByText("Loading…")).toBeNull();
    answer({ ...trailer, fleetNumber: "RENEWED-TR" });
    await waitForCachedContext(client, "v2", (c) => c.fleetNumber === "RENEWED-TR");

    heldOnScreen();
    expect(screen.getAllByText("BAC711TR")).not.toHaveLength(0);
  });

  it("keeps every unit on the walk-around when a renewal after Start drops the combination", async () => {
    const user = newUser();
    stubApi(201, [{ ...rigMotive, combination: null }, trailer]);
    const client = cachedAt(dayAgo(), [rigMotive, trailer]);
    await offTheNetwork(async () => {
      mount(client);
      await user.click(await screen.findByRole("button", { name: /start inspection/i }));
      await screen.findAllByRole("button", { name: /, BAC711TR, / });
    });
    await waitForCachedContext(client, "v1", (c) => c.combination === null);

    expect(screen.getByRole("heading", { name: "0 of 3 done" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /, BAC711TR, / })).toHaveLength(2);
  });

  it("reloads only the rig member that has no copy", async () => {
    const user = newUser();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    mount(cachedAt(dayAgo(), [rigMotive]));
    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await screen.findByRole("button", { name: "Reload rig" });
    const api = stubApi(201, [{ ...rigMotive, fleetNumber: "RENEWED" }, trailer]);
    await user.click(screen.getByRole("button", { name: "Reload rig" }));

    await screen.findAllByRole("button", { name: /, BAC711TR, / });
    expect(contextReads(api)).toEqual(["/api/capture/vehicles/v2"]);
    heldOnScreen();
  });

  it.each([
    ["an invalidate", (c: QueryClient) => c.invalidateQueries({ queryKey: ["capture-context"] })],
    ["a refetch", (c: QueryClient) => c.refetchQueries({ queryKey: ["capture-context"] })],
  ])("keeps the walk-around on its context through %s of the key", async (_name, call) => {
    const user = newUser();
    stubApi();
    const client = testQueryClient();
    mount(client);
    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await user.click(await screen.findByRole("button", { name: /^Position 1,/ }));
    await user.click(screen.getByRole("button", { name: "1" }));
    stubApi(201, [renewedWithStricterThreshold]);

    await act(() => call(client));
    await waitForCachedContext(client, "v1", (c) => c.fleetNumber === "RENEWED");
    await user.click(screen.getByRole("button", { name: "3" }));

    heldOnScreen();
    expect(screen.getByLabelText("Tread reading 1 of 3")).toHaveTextContent("13");
  });

  it("keeps the walk-around on its context while a reset of the key refetches", async () => {
    const user = newUser();
    const api = stubApi();
    const client = testQueryClient();
    mount(client);
    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await user.click(await screen.findByRole("button", { name: /^Position 1,/ }));
    await user.click(screen.getByRole("button", { name: "1" }));
    api.mockImplementation(() => new Promise<never>((resolve) => void resolve));

    act(() => void client.resetQueries({ queryKey: ["capture-context"] }));
    await waitFor(() =>
      expect(client.getQueryState(captureContextKey("v1"))?.status).toBe("pending"),
    );
    await user.click(screen.getByRole("button", { name: "3" }));

    heldOnScreen();
    expect(screen.getByLabelText("Tread reading 1 of 3")).toHaveTextContent("13");
  });

  it("keeps a rig's walk-around when a reset of the key fails to refetch", async () => {
    const user = newUser();
    stubApi(201, [rigMotive, trailer]);
    const client = testQueryClient();
    mount(client);
    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await screen.findAllByRole("button", { name: /, BAC711TR, / });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));

    await act(() => client.resetQueries({ queryKey: ["capture-context"] }));
    await waitFor(() =>
      expect(client.getQueryState(captureContextKey("v2"))?.status).toBe("error"),
    );

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getAllByRole("button", { name: /, BAC711TR, / })).toHaveLength(2);
    heldOnScreen();
  });

  it("resumes a same-tab remount on the contexts held at Start", async () => {
    const user = newUser();
    stubApi(201, [renewedWithStricterThreshold]);
    const client = cachedAt(dayAgo());
    await offTheNetwork(async () => {
      mount(client);
      await user.click(await screen.findByRole("button", { name: /start inspection/i }));
      await screen.findAllByRole("button", { name: /^Position 1,/ });
    });
    await waitForCachedContext(client, "v1", (c) => c.fleetNumber === "RENEWED");
    cleanup();

    mount(client);
    await screen.findAllByRole("button", { name: /^Position 1,/ });
    heldOnScreen();
  });
});

describe("a cold reload of a rig draft after the office changed the rig", () => {
  const unit = (vehicleId: string, fleetNumber: string): CaptureContext => ({
    ...trailer,
    vehicleId,
    fleetNumber,
    positions: trailer.positions.map((p) => ({ ...p, vehicleId })),
  });
  const member = (vehicleId: string, fleetNumber: string, sequence: number) => ({
    vehicleId,
    fleetNumber,
    sequence,
    descriptor: null,
  });
  const stamped = (observed: string[]) =>
    startDraft({
      driverSubject: DRIVER,
      vehicleId: "v1",
      taskId: null,
      startedAt: "2026-10-22T06:00:00.000Z",
      fleetNumber: "BAC039SP",
      combinationId: "c1",
      observedMemberVehicleIds: observed,
    });
  const unitsRead = (api: ReturnType<typeof stubApi>) =>
    contextReads(api)
      .map((u) => u.split("?")[0].split("/").pop())
      .sort();
  const settled = () => waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());

  it("walks every unit the draft observed when the read serves no rig", async () => {
    await stamped(["v1", "v2"]);
    const api = stubApi(201, [{ ...rigMotive, combination: null }, trailer]);
    renderFlow();

    await settled();
    expect(screen.getByRole("heading", { name: /done$/ })).toHaveTextContent("0 of 3 done");
    expect(screen.getAllByRole("button", { name: /, BAC711TR, / })).toHaveLength(2);
    expect(unitsRead(api)).toEqual(["v1", "v2"]);
  });

  it("walks its own unit when the draft observed none and the read serves another rig", async () => {
    await stamped([]);
    stubApi(201, [{ ...rigMotive, combination: { ...rigMotive.combination!, id: "c2" } }, trailer]);
    renderFlow();

    await settled();
    expect(screen.getByRole("heading", { name: /done$/ })).toHaveTextContent("0 of 1 done");
  });

  it("walks the draft's units in the draft's order when the read serves another rig", async () => {
    await stamped(["v1", "v2", "v4"]);
    const api = stubApi(201, [
      {
        ...rigMotive,
        combination: {
          id: "c2",
          members: [
            member("v1", "BAC039SP", 1),
            member("v4", "BAC744TR", 2),
            member("v3", "BAC733TR", 3),
          ],
        },
      },
      trailer,
      unit("v3", "BAC733TR"),
      unit("v4", "BAC744TR"),
    ]);
    renderFlow();

    await settled();
    expect(screen.getByRole("heading", { name: /done$/ })).toHaveTextContent("0 of 5 done");
    expect(screen.getByRole("button", { name: /^Position 1, BAC039SP,/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Position 3, BAC711TR,/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Position 5, BAC744TR,/ })).toBeInTheDocument();
    expect(unitsRead(api)).toEqual(["v1", "v2", "v4"]);
  });

  it("says the driver has no permission when a unit in the draft answers 403", async () => {
    await stamped(["v1", "v2"]);
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) =>
        Promise.resolve(
          url.split("?")[0].endsWith("/v1")
            ? respond(200, { ...rigMotive, combination: null })
            : respond(403, { code: "forbidden", message: "x" }),
        ),
      ),
    );
    renderFlow();

    await settled();
    expect(screen.getByRole("alert").textContent).toBe(
      "You do not have permission to inspect a unit on this rig. Ask your fleet office to check you are assigned to it. Your readings are saved.",
    );
  });
});

describe("a held 401 inside capture", () => {
  it("tells the driver to sign in to send it when the submit is refused with 401", async () => {
    const user = newUser();
    stubApi(401, [context], "unauthorized");
    renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    await user.click(screen.getByRole("button", { name: /submit inspection/i }));

    expect(await screen.findByRole("heading", { name: "Inspection saved" })).toBeInTheDocument();
    expect(screen.getByText("Sign in to send it.")).toBeInTheDocument();
    expect(await db.table("outbox").count()).toBe(1);
  });
});

describe("what the done screen says a queued submit waits on", () => {
  it("names the capturing driver's sign-in when the credential is another driver's", async () => {
    const user = newUser();
    const api = stubApi(201);
    renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    setDevActorId("oid-driver-2");
    await user.click(screen.getByRole("button", { name: /submit inspection/i }));

    expect(await screen.findByRole("heading", { name: "Inspection saved" })).toBeInTheDocument();
    expect(
      screen.getByText("The driver who captured it needs to sign in here to send it."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/while the app is open with signal/)).toBeNull();
    expect(api.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(0);
    expect(await db.table("outbox").count()).toBe(1);
  });

  it("keeps the signal line for this driver's submit with no signal", async () => {
    const user = newUser();
    stubApi(201);
    renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await user.click(screen.getByRole("button", { name: /submit inspection/i }));

    expect(await screen.findByRole("heading", { name: "Inspection saved" })).toBeInTheDocument();
    expect(
      screen.getByText(
        "It sends by itself while the app is open with signal. You can close the app.",
      ),
    ).toBeInTheDocument();
    expect(await db.table("outbox").count()).toBe(1);
  });

  it("lands on the saved screen, and raises nothing, when the send fails after the queue write", async () => {
    const user = newUser();
    stubApi(201);
    renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    vi.spyOn(db.table("outbox"), "get").mockRejectedValue(new Error("blocked"));
    await user.click(screen.getByRole("button", { name: /submit inspection/i }));

    expect(await screen.findByRole("heading", { name: "Inspection saved" })).toBeInTheDocument();
    expect(
      screen.getByText(
        "Your inspection is saved on this phone and will send when the signal returns.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /submit inspection/i })).toBeNull();
    expect(readStorageFaults().unsavedWrite).toBe(false);
    expect(await db.table("outbox").count()).toBe(1);
  });

  it.each([
    { status: 201, heading: "Inspection sent", held: 0 },
    { status: 422, heading: "This one needs the office", held: 1 },
  ])(
    "reads the queue again after a failed read, and says $heading for a $status",
    async ({ status, heading, held }) => {
      const user = newUser();
      stubApi(status, [context], status < 400 ? null : "TY003");
      renderFlow();

      await user.click(await screen.findByRole("button", { name: /start inspection/i }));
      await capturePosition(user);
      await user.click(screen.getByRole("button", { name: /review and submit/i }));
      const outbox = await import("./outbox");
      vi.spyOn(outbox, "listOutbox").mockRejectedValueOnce(new Error("blocked"));
      await user.click(screen.getByRole("button", { name: /submit inspection/i }));

      expect(await screen.findByRole("heading", { name: heading })).toBeInTheDocument();
      expect(screen.queryByText(/will send when the signal returns/)).toBeNull();
      expect(readStorageFaults().unsavedWrite).toBe(false);
      expect(await db.table("outbox").count()).toBe(held);
    },
  );

  it.each([
    {
      held: "a 401",
      words: "Sign in to send it.",
      submit: () => stubApi(401, [context], "unauthorized"),
    },
    {
      held: "a stamp held for another driver",
      words: "The driver who captured it needs to sign in here to send it.",
      submit: () => {
        const api = stubApi(201);
        setDevActorId("oid-driver-2");
        return api;
      },
    },
  ])("names the hold when the second queue read finds $held", async ({ words, submit }) => {
    const user = newUser();
    stubApi(201);
    renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    submit();
    const outbox = await import("./outbox");
    vi.spyOn(outbox, "listOutbox").mockRejectedValueOnce(new Error("blocked"));
    await user.click(screen.getByRole("button", { name: /submit inspection/i }));

    expect(await screen.findByRole("heading", { name: "Inspection saved" })).toBeInTheDocument();
    expect(screen.getByText(words)).toBeInTheDocument();
    expect(screen.queryByText(/will send when the signal returns/)).toBeNull();
    expect(readStorageFaults().unsavedWrite).toBe(false);
    expect(await db.table("outbox").count()).toBe(1);
  });

  it("keeps the saved-on-this-phone words when the queue read fails twice", async () => {
    const user = newUser();
    stubApi(422, [context], "TY003");
    renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    const outbox = await import("./outbox");
    vi.spyOn(outbox, "listOutbox").mockRejectedValue(new Error("blocked"));
    await user.click(screen.getByRole("button", { name: /submit inspection/i }));

    expect(await screen.findByRole("heading", { name: "Inspection saved" })).toBeInTheDocument();
    expect(
      screen.getByText(
        "Your inspection is saved on this phone and will send when the signal returns.",
      ),
    ).toBeInTheDocument();
    expect(readStorageFaults().unsavedWrite).toBe(false);
  });
});

const UNAVAILABLE =
  "This phone is not letting the app save anything, so an inspection cannot be started. Private browsing or a work-phone setting usually causes this.";
const DEGRADED =
  "This phone is not saving reliably. Keep the app open until this inspection has been sent.";

describe("a storage fault that outlives the page", () => {
  it("clears the unsaved-write warning when the submit's queue write resolves", async () => {
    const user = newUser();
    stubApi(201);
    renderFlow();
    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    act(() => writeFailed());
    expect(screen.getByText(DEGRADED)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    await user.click(screen.getByRole("button", { name: /submit inspection/i }));

    await screen.findByRole("status");
    expect(screen.queryByText(DEGRADED)).toBeNull();
    expect(readStorageFaults().unsavedWrite).toBe(false);
  });

  it("locks the review's boxes and Send while the send is in flight, and raises no storage warning", async () => {
    const user = newUser();
    const api = stubApi(201);
    let releasePost: () => void = () => undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: { method?: string; body?: string }) => {
        if (init?.method !== "POST") return api(url, init);
        return new Promise((resolve) => {
          releasePost = () => resolve(api(url, init));
        });
      }),
    );
    renderFlow();
    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    await user.click(screen.getByRole("button", { name: /submit inspection/i }));
    await vi.waitFor(async () => expect(await loadDraft()).toBeUndefined());

    const defect = screen.getByRole("textbox", { name: /anything else wrong/i });
    await user.type(defect, "Mirror");
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText(DEGRADED)).toBeNull();
    expect(defect).toBeDisabled();
    expect(screen.getByRole("textbox", { name: /comments about the tyres/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /submit inspection/i })).toBeDisabled();

    releasePost();
    expect(await screen.findByRole("heading", { name: "Inspection sent" })).toBeInTheDocument();
    expect(screen.queryByText(DEGRADED)).toBeNull();
    expect(readStorageFaults().unsavedWrite).toBe(false);
  });

  it("keeps the driver on the review while Send waits", async () => {
    const user = newUser();
    const api = stubApi(201);
    let releasePost: () => void = () => undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: { method?: string; body?: string }) => {
        if (init?.method !== "POST") return api(url, init);
        return new Promise((resolve) => {
          releasePost = () => resolve(api(url, init));
        });
      }),
    );
    renderFlow();
    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    await user.click(screen.getByRole("button", { name: /submit inspection/i }));
    await vi.waitFor(async () => expect(await loadDraft()).toBeUndefined());

    const back = screen.getByRole("button", { name: /back to the vehicle/i });
    expect(back).toBeDisabled();
    await user.click(back);
    expect(screen.getByRole("heading", { name: "Review" })).toBeInTheDocument();

    releasePost();
    expect(await screen.findByRole("heading", { name: "Inspection sent" })).toBeInTheDocument();
    expect(readStorageFaults().unsavedWrite).toBe(false);
  });

  it("clears the unsaved-write warning when the driver discards the inspection", async () => {
    const user = newUser();
    stubApi();
    renderFlow();
    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    const discard = await screen.findByRole("button", { name: /discard this inspection/i });
    act(() => writeFailed());
    expect(screen.getByText(DEGRADED)).toBeInTheDocument();
    await user.click(discard);
    await user.click(screen.getByRole("button", { name: "Discard" }));

    expect(await screen.findByRole("button", { name: /start inspection/i })).toBeInTheDocument();
    expect(screen.queryByText(DEGRADED)).toBeNull();
  });

  it("clears the unsaved-write warning when the other vehicle's inspection is discarded", async () => {
    const user = newUser();
    stubApi();
    await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v-wrong",
      taskId: null,
      startedAt: new Date().toISOString(),
      fleetNumber: "BAC711TR",
    });
    writeFailed();
    renderFlow();
    await user.click(await screen.findByRole("button", { name: /discard it/i }));
    expect(screen.getByText(DEGRADED)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Discard" }));

    expect(await screen.findByRole("button", { name: /start inspection/i })).toBeInTheDocument();
    expect(screen.queryByText(DEGRADED)).toBeNull();
  });

  it("clears the unsaved-write warning when the draft read finds no draft", async () => {
    stubApi();
    writeFailed();
    renderFlow();
    expect(screen.getByText(DEGRADED)).toBeInTheDocument();

    await waitFor(() => expect(readStorageFaults().unsavedWrite).toBe(false));
    expect(await screen.findByRole("button", { name: /start inspection/i })).toBeEnabled();
    expect(screen.queryByText(DEGRADED)).toBeNull();
  });

  it("keeps the unsaved-write warning across a navigation", async () => {
    const user = newUser();
    stubApi();
    await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v1",
      taskId: null,
      startedAt: new Date().toISOString(),
    });
    writeFailed();
    renderWithActor(
      <Routes>
        <Route
          path="/capture/v1"
          element={
            <>
              <CaptureFlow vehicleId="v1" taskId={null} />
              <Link to="/elsewhere">Leave</Link>
            </>
          }
        />
        <Route path="/elsewhere" element={<Link to="/capture/v1">Return</Link>} />
      </Routes>,
      { withRouter: true, initialEntries: ["/capture/v1"] },
    );
    expect(await screen.findByText(DEGRADED)).toBeInTheDocument();

    await user.click(screen.getByRole("link", { name: "Leave" }));
    await user.click(await screen.findByRole("link", { name: "Return" }));

    await screen.findAllByRole("button", { name: /^Position 1,/ });
    expect(screen.getByText(DEGRADED)).toBeInTheDocument();
  });

  it("shows the blocked banner over an unsaved write, and the unsaved-write one again once a recheck finds the draft", async () => {
    const user = newUser();
    stubApi();
    await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v1",
      taskId: null,
      startedAt: new Date().toISOString(),
    });
    writeFailed();
    const blocked = vi.spyOn(db.drafts, "get").mockRejectedValue(new Error("storage blocked"));
    renderFlow();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(UNAVAILABLE);
    expect(alert).not.toHaveTextContent(DEGRADED);
    expect(screen.getByRole("button", { name: /recheck storage/i })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /start inspection/i })).toBeDisabled();

    blocked.mockRestore();
    await user.click(screen.getByRole("button", { name: /recheck storage/i }));

    expect(await screen.findByText(DEGRADED)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /recheck storage/i })).toBeNull();
    await screen.findAllByRole("button", { name: /^Position 1,/ });
  });
});

describe("a refresh that fails with a copy in hand", () => {
  function serveUnits(replies: Record<string, () => Promise<Response>>) {
    const api = vi.fn((url: string) => {
      const reply = replies[url.split("?")[0].split("/").pop() ?? ""];
      return reply ? reply() : Promise.reject(new TypeError("Failed to fetch"));
    });
    vi.stubGlobal("fetch", api);
    return api;
  }
  const ok = (c: CaptureContext) => () => Promise.resolve(respond(200, c));
  const answer = (status: number, code: string) => () =>
    Promise.resolve(respond(status, { code, message: "x" }));
  const offline = () => Promise.reject(new TypeError("Failed to fetch"));
  const reads = (api: ReturnType<typeof serveUnits>) => api.mock.calls.map(([url]) => url);
  const copyDate = (at: number) => formatTenantDate(new Date(at), "Africa/Johannesburg");
  const mount = (client: QueryClient) => renderFlow({ client });

  it("keeps the start screen, says so with the copy's date, and starts", async () => {
    const user = newUser();
    const at = dayAgo();
    serveUnits({ v1: offline });
    mount(cachedAt(at));

    const notice = await screen.findByRole("status");
    expect(
      within(notice).getByText(
        `Could not refresh this vehicle. Showing the copy from ${copyDate(at)}. Find signal, then reload.`,
      ),
    ).toBeInTheDocument();
    expect(notice).not.toContainElement(screen.getByRole("button", { name: "Reload vehicle" }));
    await user.click(screen.getByRole("button", { name: /start inspection/i }));
    expect(await screen.findAllByRole("button", { name: /^Position 1,/ })).not.toHaveLength(0);
  });

  it("fetches again from the notice, and a success removes it", async () => {
    const user = newUser();
    serveUnits({ v1: offline });
    mount(cachedAt(dayAgo()));
    const reload = await screen.findByRole("button", { name: "Reload vehicle" });
    const again = serveUnits({ v1: ok({ ...context, lastOdometerAgeDays: 2 }) });
    await user.click(reload);

    expect(await screen.findByText("Last reading 412,180 km, 2 days ago")).toBeInTheDocument();
    expect(screen.queryByRole("status")).toBeNull();
    expect(reads(again)).toEqual(["/api/capture/vehicles/v1"]);
  });

  it("stops on the refusal when the vehicle's refresh is refused, and a later success brings Start back", async () => {
    serveUnits({ v1: answer(403, "forbidden") });
    mount(cachedAt(dayAgo()));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "You do not have permission to inspect this vehicle. Ask your fleet office to check you are assigned to it.",
    );
    expect(screen.queryByRole("button", { name: /start inspection/i })).toBeNull();
    expect(screen.getByRole("link", { name: "My inspections" })).toHaveAttribute("href", "/my");

    serveUnits({ v1: ok({ ...context, lastOdometerAgeDays: 2 }) });
    try {
      act(() => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      });
      expect(await screen.findByText("Last reading 412,180 km, 2 days ago")).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /start inspection/i })).toBeEnabled();
    } finally {
      focusManager.setFocused(undefined);
    }
  });

  it("keeps the start screen with a rig member's refusal as the notice", async () => {
    const at = dayAgo();
    serveUnits({ v1: ok(rigMotive), v2: answer(403, "forbidden") });
    mount(cachedAt(at, [rigMotive, trailer]));

    const notice = await screen.findByRole("status");
    expect(
      within(notice).getByText(
        `You do not have permission to inspect a unit on this rig. Ask your fleet office to check you are assigned to it. Showing the copy from ${copyDate(at)}.`,
      ),
    ).toBeInTheDocument();
    const wayBack = screen.getByRole("link", { name: "My inspections" });
    expect(wayBack).toHaveAttribute("href", "/my");
    expect(notice).not.toContainElement(wayBack);
    expect(screen.getByRole("button", { name: /start inspection/i })).toBeEnabled();
  });

  const refusedWords = (d: string) =>
    `You do not have permission to inspect a unit on this rig. Ask your fleet office to check you are assigned to it. Showing the copy from ${d}.`;
  const latchedWords = (d: string) =>
    `Sign-in is unavailable right now. Try again shortly. Showing the copy from ${d}.`;
  it.each([
    ["an earlier member's lost signal", offline, answer(403, "forbidden"), refusedWords],
    ["a later member's lost signal", answer(403, "forbidden"), offline, refusedWords],
    [
      "an earlier member's latched store",
      answer(503, "auth_unavailable"),
      answer(403, "forbidden"),
      refusedWords,
    ],
    [
      "an earlier member's latched store, for a missing setting",
      answer(503, "auth_unavailable"),
      answer(422, "TY005"),
      (d: string) => `${SETTING_MISSING} Showing the copy from ${d}.`,
    ],
    [
      "an earlier member's lost signal, for a latched store",
      offline,
      answer(503, "auth_unavailable"),
      latchedWords,
    ],
  ])(
    "shows the most serious member failure whatever order they come in: %s",
    async (_, link1Reply, link2Reply, words) => {
      const at = dayAgo();
      const superlink: CaptureContext = {
        ...context,
        combination: {
          id: "c1",
          members: [
            ...(rigMotive.combination?.members ?? []),
            { vehicleId: "v3", fleetNumber: "BAC722TR", sequence: 3, descriptor: "Link 2" },
          ],
        },
      };
      const link2: CaptureContext = {
        ...trailer,
        vehicleId: "v3",
        fleetNumber: "BAC722TR",
        positions: trailer.positions.map((p) => ({ ...p, vehicleId: "v3" })),
      };
      serveUnits({ v1: ok(superlink), v2: link1Reply, v3: link2Reply });
      mount(cachedAt(at, [superlink, trailer, link2]));

      const notice = await screen.findByRole("status");
      expect(within(notice).getByText(words(copyDate(at)))).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /start inspection/i })).toBeEnabled();
    },
  );

  it("words one notice for the vehicle, with the older copy's date, and reloads every unit that failed", async () => {
    const user = newUser();
    const motiveAt = dayAgo();
    const memberAt = motiveAt - 86_400_000;
    const client = testQueryClient();
    client.setQueryData(captureContextKey("v1"), rigMotive, { updatedAt: motiveAt });
    client.setQueryData(captureContextKey("v2"), trailer, { updatedAt: memberAt });
    const api = serveUnits({});
    mount(client);

    const notice = await screen.findByRole("status");
    expect(
      within(notice).getByText(
        `Could not refresh this vehicle. Showing the copy from ${copyDate(memberAt)}. Find signal, then reload.`,
      ),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("status")).toHaveLength(1);
    const before = reads(api).length;
    await user.click(screen.getByRole("button", { name: "Reload vehicle" }));

    await waitFor(() =>
      expect(reads(api).slice(before).sort()).toEqual([
        "/api/capture/vehicles/v1",
        "/api/capture/vehicles/v2",
      ]),
    );
  });

  it.each([
    [
      "a 500",
      answer(500, "internal"),
      (d: string) =>
        `Could not refresh this vehicle. Showing the copy from ${d}. Find signal, then reload.`,
      "Reload vehicle",
    ],
    [
      "a 401",
      answer(401, "unauthorized"),
      (d: string) => `Sign in to refresh this vehicle. Showing the copy from ${d}.`,
      "Reload vehicle",
    ],
    [
      "a missing setting",
      answer(422, "TY005"),
      (d: string) => `${SETTING_MISSING} Showing the copy from ${d}.`,
      "Reload vehicle",
    ],
    [
      "a sign-in that was not renewed",
      answer(503, "not_renewed"),
      (d: string) =>
        `Could not refresh this vehicle. Showing the copy from ${d}. Find signal, then reload.`,
      "Reload vehicle",
    ],
    [
      "a latched sign-in store",
      answer(503, "auth_unavailable"),
      (d: string) =>
        `Sign-in is unavailable right now. Try again shortly. Showing the copy from ${d}.`,
      "Try again",
    ],
  ])(
    "words %s the way the load failure does, with refresh for load",
    async (_, reply, words, control) => {
      const at = dayAgo();
      serveUnits({ v1: reply });
      mount(cachedAt(at));

      const notice = await screen.findByRole("status");
      expect(within(notice).getByText(words(copyDate(at)))).toBeInTheDocument();
      expect(notice).not.toContainElement(screen.getByRole("button", { name: control }));
      expect(screen.getByRole("button", { name: /start inspection/i })).toBeEnabled();
    },
  );
});
const k1: MyTask = {
  id: "k1",
  vehicleId: "v1",
  fleetNumber: "BAC039SP",
  dueAt: "2026-11-21T21:59:59Z",
  state: "OPEN",
  overdue: false,
  captureVehicleId: "v1",
};
const k2: MyTask = { ...k1, id: "k2", dueAt: "2026-11-22T21:59:59Z" };
const k3: MyTask = {
  ...k1,
  id: "k3",
  vehicleId: "v2",
  fleetNumber: "BAC711TR",
};
const k9: MyTask = {
  ...k1,
  id: "k9",
  vehicleId: "v9",
  fleetNumber: "BAC100SP",
  captureVehicleId: "v9",
};
const PICK = "More than one inspection is due on this vehicle. Choose the one to start.";
const HELD_AT = "2026-11-20T06:00:00.000Z";
const NOTHING_DUE =
  "Nothing is due on this vehicle for you. An inspection starts from a task on My inspections.";
const CHOICE = /The task you opened is a different one/;

function renderScoped(linkTaskId: string | null, client = testQueryClient()) {
  return renderWithActor(<CaptureFlow vehicleId="v1" taskId={linkTaskId} />, {
    withRouter: true,
    client,
    actor: { role: "DRIVER", scope: "DEPOT" },
  });
}

function Where() {
  const at = useLocation();
  const how = useNavigationType();
  return <p>{`${how} ${at.pathname}${at.search}`}</p>;
}

function BrowserBack() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => void navigate(-1)}>
      Browser back
    </button>
  );
}

function renderRouted(at: string, client = testQueryClient()) {
  return renderWithActor(
    <>
      <FreshPageRoutes>
        <Route path="/capture/:vehicleId" element={<CaptureRoute />} />
        <Route path="/my" element={<p>My page</p>} />
      </FreshPageRoutes>
      <Where />
      <BrowserBack />
    </>,
    {
      capabilities: ["CaptureInspection"],
      withRouter: true,
      initialEntries: ["/my", at],
      client,
      actor: { role: "DRIVER", scope: "DEPOT" },
    },
  );
}

async function holdDraft(observed: string[] = ["v1"], taskId = "k1") {
  await startDraft({
    driverSubject: DRIVER,
    vehicleId: "v1",
    taskId,
    startedAt: HELD_AT,
    fleetNumber: "BAC039SP",
    observedMemberVehicleIds: observed,
  });
}

const walkAround = () => screen.findByRole("heading", { name: /^\d+ of \d+ done$/ });
const startButton = () => screen.findByRole("button", { name: /start inspection/i });
const tasksAsked = (api: ReturnType<typeof stubApi>) =>
  api.mock.calls.some(([url]) => url.startsWith("/api/my/tasks"));

describe("the task gate (TYRE-319)", () => {
  it("a link to an open task shows Start", async () => {
    stubApi(201, [context], null, [k1]);
    renderScoped("k1");
    await startButton();
  });

  it("a cached link task shows Start at once while the list's refetch is still in flight", async () => {
    stubApi(201, [context], null, "pending");
    const client = testQueryClient();
    client.setQueryData(myTasksQuery().queryKey, [k1]);
    renderScoped("k1", client);

    await startButton();
    expect(screen.queryByText("Loading…")).toBeNull();
  });

  it("no task of the driver's on this unit shows no form, the words and the way back", async () => {
    stubApi(201, [context], null, [k9]);
    renderScoped(null);

    expect(await screen.findByText(NOTHING_DUE)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "My inspections" })).toHaveAttribute("href", "/my");
    expect(screen.queryByRole("button", { name: /start inspection/i })).toBeNull();
  });

  it("a link task not listed, with nothing due on the unit, is nothing due", async () => {
    stubApi(201, [context], null, [k9]);
    renderScoped("k1");

    expect(await screen.findByText(NOTHING_DUE)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /start inspection/i })).toBeNull();
  });

  it("a link with no task waits on a pending read", async () => {
    stubApi(201, [context], null, "pending");
    const client = testQueryClient();
    renderScoped(null, client);

    await waitForCachedContext(client, "v1", () => true);
    await expect(screen.findByText(NOTHING_DUE, undefined, { timeout: 500 })).rejects.toThrow();
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /start inspection/i })).toBeNull();
  });

  it("one open task shows Start with nothing else to tap, and the submit cites it", async () => {
    const user = newUser();
    const api = stubApi(201, [context], null, [k1]);
    renderScoped(null);

    const start = await startButton();
    expect(screen.queryByText(PICK)).toBeNull();
    expect(screen.queryByText(NOTHING_DUE)).toBeNull();
    await user.click(start);
    await walkAround();
    expect((await loadDraft())?.taskId).toBe("k1");
    await capturePosition(user);
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    await user.click(screen.getByRole("button", { name: /submit inspection/i }));
    await screen.findByText("Inspection sent");
    const [, init] = api.mock.calls.find(([, i]) => i?.method === "POST") ?? [];
    expect((JSON.parse(init?.body ?? "{}") as { task_id?: string }).task_id).toBe("k1");
  });

  it("a link task that is not usable stands aside for the one open task", async () => {
    const user = newUser();
    stubApi(201, [context], null, [k1]);
    renderScoped("k9");

    await user.click(await startButton());
    await walkAround();
    expect((await loadDraft())?.taskId).toBe("k1");
  });

  it("a towed unit's lone task, unticked, blocks Start with that unit's fleet number", async () => {
    const user = newUser();
    stubApi(201, [rigMotive, trailer], null, [k3]);
    renderScoped(null);

    await startButton();
    await user.click(screen.getByRole("checkbox", { name: /BAC711TR/ }));
    expect(
      screen.getByText(
        "This inspection is for BAC711TR. Tick it to inspect it, or tell your fleet office it is not attached.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /start inspection/i })).toBeNull();

    await user.click(screen.getByRole("checkbox", { name: /BAC711TR/ }));
    await startButton();
  });

  it("several tasks show the pick screen, and a row opens that task's Start", async () => {
    const user = newUser();
    stubApi(201, [context], null, [k2, k1]);
    renderRouted("/capture/v1");

    expect(await screen.findByText(PICK)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /start inspection/i })).toBeNull();
    const rows = screen.getAllByRole("link", { name: /^BAC039SP, due / });
    expect(rows.map((r) => r.getAttribute("href"))).toEqual([
      "/capture/v1?taskId=k1",
      "/capture/v1?taskId=k2",
    ]);
    await user.click(rows[1]);
    await user.click(await startButton());
    await walkAround();
    expect((await loadDraft())?.taskId).toBe("k2");
  });

  it("Back from the motive's walk-around to a trailer's pick, then Discard, shows the trailer's pick", async () => {
    const user = newUser();
    const k5: MyTask = { ...k3, id: "k5", dueAt: "2026-11-23T21:59:59Z" };
    stubApi(201, [rigMotive, trailer], null, [k3, k5]);
    renderRouted("/capture/v2");

    expect(await screen.findByText(PICK)).toBeInTheDocument();
    await user.click(screen.getAllByRole("link", { name: /^BAC711TR, due / })[0]);
    expect(await screen.findByText("PUSH /capture/v1?taskId=k3")).toBeInTheDocument();
    await user.click(await startButton());
    await walkAround();
    await user.click(screen.getByRole("button", { name: "Browser back" }));
    expect(await screen.findByText("POP /capture/v2")).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: /discard it/i }));
    await user.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(async () => expect(await loadDraft()).toBeUndefined());
    expect(await screen.findByText(PICK)).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /^\d+ of \d+ done$/ })).toBeNull();
  });

  it("a coupled trailer's address replaces itself with the motive's, naming its task", async () => {
    const user = newUser();
    stubApi(201, [rigMotive, trailer], null, [k3]);
    renderRouted("/capture/v2");

    expect(await screen.findByText("REPLACE /capture/v1?taskId=k3")).toBeInTheDocument();
    await user.click(await startButton());
    await walkAround();
    const draft = await loadDraft();
    expect(draft?.taskId).toBe("k3");
    expect(draft?.vehicleId).toBe("v1");
  });

  it("a coupled trailer's address does the same when the link names the trailer's own task", async () => {
    stubApi(201, [rigMotive, trailer], null, [k3]);
    renderRouted("/capture/v2?taskId=k3");

    expect(await screen.findByText("REPLACE /capture/v1?taskId=k3")).toBeInTheDocument();
    await startButton();
  });

  it("a coupled trailer's address forwards when the trailer's own read is refused", async () => {
    stubApi(201, [rigMotive], null, [k3]);
    renderRouted("/capture/v2");

    expect(await screen.findByText("REPLACE /capture/v1?taskId=k3")).toBeInTheDocument();
    await startButton();
  });

  it("goes on to the trailer's own Start once the motive is done and only the trailer is due", async () => {
    const client = testQueryClient();
    const alone: CaptureContext = { ...trailer, combination: null };
    stubApi(201, [rigMotive, alone], null, [k3]);
    renderRouted("/capture/v1?taskId=k3", client);
    await startButton();

    stubApi(201, [alone], null, [{ ...k3, captureVehicleId: "v2" }]);
    await act(() => client.refetchQueries({ queryKey: myTasksQuery().queryKey }));

    expect(await screen.findByText("REPLACE /capture/v2?taskId=k3")).toBeInTheDocument();
    expect(await screen.findByRole("heading", { level: 1, name: "BAC711TR" })).toBeInTheDocument();
    expect(screen.queryByText(NOTHING_DUE)).toBeNull();
  });

  it("a forward after the driver narrowed the rig starts the motive's own, named for it", async () => {
    const user = newUser();
    const client = testQueryClient();
    const taskListedBeforeCoupling: MyTask = { ...k3, id: "k4", captureVehicleId: "v2" };
    const coupled: CaptureContext = { ...trailer, combination: rigMotive.combination };
    stubApi(201, [rigMotive, coupled], null, [taskListedBeforeCoupling]);
    renderWithActor(
      <ThemeContext value={sandboxTheme}>
        <Page name="Inspection">
          <FreshPageRoutes>
            <Route path="/capture/:vehicleId" element={<CaptureRoute />} />
          </FreshPageRoutes>
          <Where />
        </Page>
      </ThemeContext>,
      {
        capabilities: ["CaptureInspection"],
        withRouter: true,
        initialEntries: ["/my", "/capture/v2?taskId=k4"],
        client,
        actor: { role: "DRIVER", scope: "DEPOT" },
      },
    );
    await startButton();
    await user.click(screen.getByRole("checkbox", { name: /BAC039SP/ }));

    stubApi(201, [rigMotive, coupled], null, [k3]);
    await act(() => client.refetchQueries({ queryKey: myTasksQuery().queryKey }));
    expect(await screen.findByText("REPLACE /capture/v1?taskId=k3")).toBeInTheDocument();
    await startButton();
    expect(screen.getByRole("checkbox", { name: /BAC039SP/ })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /BAC711TR/ })).toBeChecked();

    await user.click(await startButton());
    await walkAround();
    expect((await loadDraft())?.observedMemberVehicleIds).toEqual(["v1", "v2"]);
    await waitFor(() => expect(document.title).toBe("Inspection of BAC039SP, Sandbox Fleet"));
  });

  it("a refetch that leaves one task on the pick screen shows its Start and writes nothing", async () => {
    const client = testQueryClient();
    stubApi(201, [context], null, [k1, k2]);
    renderRouted("/capture/v1", client);
    await screen.findByText(PICK);

    stubApi(201, [context], null, [k1]);
    await act(() => client.refetchQueries({ queryKey: myTasksQuery().queryKey }));
    await startButton();
    expect(screen.queryByText(PICK)).toBeNull();
    expect(await loadDraft()).toBeUndefined();
  });

  it("a failed read says so, reloads, and offers the way back", async () => {
    const user = newUser();
    stubApi(201, [context], null, "failed");
    renderScoped("k1");

    expect(
      await screen.findByText("Could not load your inspections. Find signal and try again."),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "My inspections" })).toHaveAttribute("href", "/my");
    expect(screen.queryByRole("button", { name: /start inspection/i })).toBeNull();

    stubApi(201, [context], null, [k1]);
    await user.click(screen.getByRole("button", { name: "Reload" }));
    await startButton();
  });

  it("waits on a pending read before a link task can start", async () => {
    stubApi(201, [context], null, "pending");
    const client = testQueryClient();
    renderScoped("k1", client);

    await waitForCachedContext(client, "v1", () => true);
    expect(await screen.findByText("Loading…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /start inspection/i })).toBeNull();
  });

  it("the draft's own task resumes at once, read pending", async () => {
    await holdDraft();
    stubApi(201, [context], null, "pending");
    renderScoped("k1");
    await walkAround();
  });

  it("a link with no task resumes the draft", async () => {
    await holdDraft();
    stubApi(201, [context], null, "pending");
    renderScoped(null);
    await walkAround();
  });

  it("a different open task on a unit the draft covers offers the choice", async () => {
    await holdDraft();
    stubApi(201, [context], null, [k1, k2]);
    renderScoped("k2");

    expect(
      await screen.findByText(
        /You have an inspection of BAC039SP in progress on this phone, started .+\. The task you opened is a different one\./,
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /^\d+ of \d+ done$/ })).toBeNull();
  });

  it("a towed unit's task the draft confirmed attached offers the choice", async () => {
    await holdDraft(["v1", "v2"]);
    stubApi(201, [rigMotive, trailer], null, [k3]);
    renderScoped("k3");
    expect(await screen.findByText(CHOICE)).toBeInTheDocument();
  });

  it.each([
    ["a task not open", ["v1"], [k1], "k2"],
    ["a towed unit's task the draft does not cover", ["v1"], [k3], "k3"],
  ])("%s resumes with the draft's own task", async (_name, observed, tasks, link) => {
    await holdDraft(observed);
    stubApi(201, [context], null, tasks);
    renderScoped(link);

    await walkAround();
    expect(screen.queryByText(CHOICE)).toBeNull();
    expect((await loadDraft())?.taskId).toBe("k1");
  });

  it("a failed read resumes", async () => {
    await holdDraft();
    stubApi(201, [context], null, "failed");
    renderScoped("k2");
    await walkAround();
    expect((await loadDraft())?.taskId).toBe("k1");
  });

  it("offline, a read that is paused resumes the draft at once (NFR-AVL-002)", async () => {
    const user = newUser();
    stubApi(201, [context], null, [k1]);
    const client = testQueryClient();
    const first = renderScoped("k1", client);
    await user.click(await startButton());
    await walkAround();
    first.unmount();

    client.removeQueries({ queryKey: myTasksQuery().queryKey });
    onlineManager.setOnline(false);
    try {
      renderScoped("k2", client);
      await walkAround();
      expect(screen.queryByText("Loading…")).toBeNull();
      expect((await loadDraft())?.taskId).toBe("k1");
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it("a read that has failed once and is retrying resumes the draft", async () => {
    await holdDraft();
    stubApi(201, [context], null, "failed");
    const client = new QueryClient({
      defaultOptions: { queries: { retry: 3, retryDelay: 60_000 } },
    });
    try {
      renderScoped("k2", client);
      await walkAround();
      expect(client.getQueryState(myTasksQuery().queryKey)?.status).toBe("pending");
    } finally {
      await client.cancelQueries();
      client.clear();
    }
  });

  it("a refetch that lists the link's task after a failed read resumed the draft keeps the walk-around", async () => {
    await holdDraft();
    stubApi(201, [context], null, "failed");
    const client = testQueryClient();
    renderScoped("k2", client);
    await walkAround();

    stubApi(201, [context], null, [k1, k2]);
    await act(() => client.refetchQueries({ queryKey: myTasksQuery().queryKey }));
    await waitFor(() =>
      expect(client.getQueryState(myTasksQuery().queryKey)?.status).toBe("success"),
    );
    await walkAround();
    expect(screen.queryByText(CHOICE)).toBeNull();
  });

  it("a tenant-wide actor starts with no task and never reads the list", async () => {
    const api = stubApi(201, [context], null, [k1]);
    renderFlow();
    await startButton();
    expect(tasksAsked(api)).toBe(false);
  });
});

describe("the choice screen (TYRE-323)", () => {
  async function holdWithReading() {
    await holdDraft();
    await savePosition({
      positionId: "p1",
      vehicleId: "v1",
      tyreId: "ty1",
      treads: [13, 13, 14],
      pressureKpa: 800,
      pressureTemperature: "UNKNOWN",
      damageType: null,
      tyreDiffers: false,
      note: null,
      seconds: 6,
      warnings: [],
    });
    return loadDraft();
  }

  it("Carry on for this task writes the task and keeps every reading", async () => {
    const user = newUser();
    const before = await holdWithReading();
    stubApi(201, [context], null, [k1, k2]);
    renderScoped("k2");

    await screen.findByText(CHOICE);
    await user.click(screen.getByRole("button", { name: "Carry on for this task" }));
    await walkAround();
    const after = await loadDraft();
    expect(after?.taskId).toBe("k2");
    expect(after?.units).toEqual([{ vehicleId: "v1", fleetNumber: "BAC039SP", positions: 1 }]);
    expect({ ...after, taskId: "k1", units: null }).toEqual(before);
  });

  it("Start again discards only after the confirm, then starts for the link's task", async () => {
    const user = newUser();
    const before = await holdWithReading();
    stubApi(201, [context], null, [k1, k2]);
    renderScoped("k2");

    await screen.findByText(CHOICE);
    await user.click(screen.getByRole("button", { name: "Start again" }));
    expect(await loadDraft()).toEqual(before);
    await user.click(screen.getByRole("button", { name: "Discard" }));
    await user.click(await startButton());
    await walkAround();
    expect((await loadDraft())?.taskId).toBe("k2");
  });

  it("leaving the choice screen writes nothing", async () => {
    const before = await holdWithReading();
    stubApi(201, [context], null, [k1, k2]);
    const { unmount } = renderScoped("k2");

    await screen.findByText(CHOICE);
    unmount();
    expect(await loadDraft()).toEqual(before);
  });

  it("a carry-on whose write fails keeps the choice screen and the draft's task", async () => {
    const user = newUser();
    await holdWithReading();
    stubApi(201, [context], null, [k1, k2]);
    renderScoped("k2");

    await screen.findByText(CHOICE);
    vi.spyOn(db.drafts, "put").mockRejectedValueOnce(new Error("quota"));
    await user.click(screen.getByRole("button", { name: "Carry on for this task" }));

    expect(await screen.findByText(DEGRADED)).toBeInTheDocument();
    expect(screen.getByText(CHOICE)).toBeInTheDocument();
    expect((await loadDraft())?.taskId).toBe("k1");
  });
});

async function whileSavesFail(act: () => Promise<void>) {
  const put = vi.spyOn(db.drafts, "put").mockRejectedValue(new Error("storage blocked"));
  await act();
  expect(await screen.findByText(DEGRADED)).toBeInTheDocument();
  put.mockRestore();
}

describe("a reading whose save failed (TYRE-543)", () => {
  const stored: DraftPosition = {
    positionId: "p1",
    vehicleId: "v1",
    tyreId: null,
    treads: [13, 13, 14],
    pressureKpa: 800,
    pressureTemperature: "COLD",
    damageType: null,
    tyreDiffers: false,
    note: null,
    seconds: 6,
    warnings: [],
  };

  async function submitted(user: UserEvent, api: ReturnType<typeof stubApi>) {
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    await user.click(screen.getByRole("button", { name: /submit inspection/i }));
    await screen.findByRole("heading", { name: "Inspection sent" });
    const posted = api.mock.calls.find(([, init]) => init?.method === "POST")?.[1];
    return JSON.parse(String(posted?.body)) as {
      completeness_pct: number;
      comment: string | null;
      task_id: string | null;
      readings: { position_id: string; treads: number[]; pressure_kpa: number | null }[];
      absent_spares: { vehicle_id: string; position_id: string }[];
    };
  }

  it("is in what Submit sends", async () => {
    const user = newUser();
    const api = stubApi(201, [twoPositions]);
    renderFlow();
    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    await screen.findByRole("region", { name: "Position 2" });
    await whileSavesFail(() => enterReadings(user));
    expect(await screen.findByRole("heading", { name: "2 of 2 done" })).toBeInTheDocument();

    const body = await submitted(user, api);

    expect(body.completeness_pct).toBe(100);
    expect(body.readings).toMatchObject([
      { position_id: "p1", treads: [13, 13, 14], pressure_kpa: 800 },
      { position_id: "p2", treads: [13, 13, 14], pressure_kpa: 800 },
    ]);
    expect(await loadDraft()).toBeUndefined();
  }, 15000);

  it("goes on top of what another tab saved to the same inspection", async () => {
    const user = newUser();
    const api = stubApi(201, [twoPositions]);
    renderFlow();
    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await walkAround();
    await whileSavesFail(() => capturePosition(user));
    await savePosition({ ...stored, positionId: "p2", treads: [9, 9, 9] });

    const body = await submitted(user, api);

    expect(body.completeness_pct).toBe(100);
    expect(body.readings).toMatchObject([
      { position_id: "p1", treads: [13, 13, 14] },
      { position_id: "p2", treads: [9, 9, 9] },
    ]);
  }, 15000);

  it("does not undo a later save of the same tyre", async () => {
    const user = newUser();
    const api = stubApi(201, [context]);
    renderFlow();
    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    await savePosition({ ...stored, treads: [9, 9, 9] });

    const body = await submitted(user, api);

    expect(body.readings).toMatchObject([{ position_id: "p1", treads: [9, 9, 9] }]);
  }, 15000);

  it("leaves another tab's No spare when a tyre here gets a note and no reading", async () => {
    const user = newUser();
    const spare = { ...withSpare.positions[1], tyreId: "t9", tyreCode: "T-0009" };
    const api = stubApi(201, [{ ...withSpare, positions: [withSpare.positions[0], spare] }]);
    renderFlow();
    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    await screen.findByRole("region", { name: /spare/i });
    await markSpareAbsent("v1", "s1");
    const toggle = screen.getByRole("button", { name: /not the tyre i expected/i });
    await user.click(toggle);
    await user.click(toggle);
    await user.click(screen.getByRole("button", { name: "Close" }));

    const body = await submitted(user, api);

    expect(body.absent_spares).toEqual([{ vehicle_id: "v1", position_id: "s1" }]);
  }, 15000);

  it("stays through No spare on this unit, and through taking that back", async () => {
    const user = newUser();
    const api = stubApi(201, [withSpare]);
    renderFlow();
    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await walkAround();
    await whileSavesFail(() => capturePosition(user));

    await user.click(await screen.findByRole("button", { name: /no spare on this unit/i }));
    expect(await screen.findByRole("heading", { name: "1 of 1 done" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Spare/ }));
    await user.click(await screen.findByRole("button", { name: "Spare is here" }));
    await user.click(await screen.findByRole("button", { name: /no spare on this unit/i }));
    expect(await screen.findByRole("heading", { name: "1 of 1 done" })).toBeInTheDocument();

    const body = await submitted(user, api);
    expect(body.readings).toMatchObject([{ position_id: "p1", treads: [13, 13, 14] }]);
    expect(body.absent_spares).toEqual([{ vehicle_id: "v1", position_id: "s1" }]);
  }, 15000);

  it("goes when its own cell is marked as carrying no spare", async () => {
    const user = newUser();
    const api = stubApi(201, [withSpare]);
    renderFlow();
    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    await screen.findByRole("region", { name: /spare/i });
    await whileSavesFail(() => enterReadings(user));
    await user.click(screen.getByRole("button", { name: /^Spare/ }));
    await user.click(await screen.findByRole("button", { name: /no spare on this unit/i }));
    expect(await screen.findByRole("heading", { name: "1 of 1 done" })).toBeInTheDocument();

    const body = await submitted(user, api);
    expect(body.readings).toMatchObject([{ position_id: "p1" }]);
    expect(body.absent_spares).toEqual([{ vehicle_id: "v1", position_id: "s1" }]);
  }, 15000);

  it("does not reach the next inspection of the same vehicle", async () => {
    const user = newUser();
    const api = stubApi(201, [twoPositions]);
    renderFlow();
    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await walkAround();
    await whileSavesFail(() => capturePosition(user));
    await user.click(screen.getByRole("button", { name: /discard this inspection/i }));
    await user.click(screen.getByRole("button", { name: "Discard" }));

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await user.click(await screen.findByRole("button", { name: /^Position 2,/ }));
    await enterReadings(user);

    const body = await submitted(user, api);
    expect(body.readings).toMatchObject([{ position_id: "p2" }]);
  }, 15000);

  it("stays through Carry on for this task", async () => {
    const user = newUser();
    await holdDraft();
    const api = stubApi(201, [context], null, [k1, k2]);
    renderWithActor(
      <>
        <Link to="/capture/v1?taskId=k2">Open the other task</Link>
        <FreshPageRoutes>
          <Route path="/capture/:vehicleId" element={<CaptureRoute />} />
        </FreshPageRoutes>
      </>,
      {
        capabilities: ["CaptureInspection"],
        withRouter: true,
        initialEntries: ["/capture/v1?taskId=k1"],
        actor: { role: "DRIVER", scope: "DEPOT" },
      },
    );
    await walkAround();
    await whileSavesFail(() => capturePosition(user));

    await user.click(screen.getByRole("link", { name: "Open the other task" }));
    await user.click(await screen.findByRole("button", { name: "Carry on for this task" }));
    expect(await screen.findByRole("heading", { name: "1 of 1 done" })).toBeInTheDocument();

    const body = await submitted(user, api);
    expect(body.task_id).toBe("k2");
    expect(body.readings).toMatchObject([{ position_id: "p1", treads: [13, 13, 14] }]);
  }, 15000);

  async function whileStoreIsBusy(act: () => Promise<void>) {
    let release: () => void = () => undefined;
    const free = new Promise<void>((resolve) => (release = resolve));
    const busy = db.transaction("rw", db.drafts, () => Dexie.waitFor(free, 10_000));
    await act();
    release();
    await busy;
  }

  it("sends No spare tapped over a digit whose save is still waiting", async () => {
    const user = newUser();
    const api = stubApi(201, [withSpare]);
    renderFlow();
    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    await screen.findByRole("region", { name: /spare/i });
    await whileStoreIsBusy(async () => {
      await user.click(screen.getByRole("button", { name: "1" }));
      await user.click(screen.getByRole("button", { name: /no spare on this unit/i }));
      expect(await screen.findByRole("heading", { name: "1 of 1 done" })).toBeInTheDocument();
    });

    const body = await submitted(user, api);
    expect(body.readings).toMatchObject([{ position_id: "p1" }]);
    expect(body.absent_spares).toEqual([{ vehicle_id: "v1", position_id: "s1" }]);
  }, 15000);

  it("keeps No spare tapped before the last pressure digit has settled", async () => {
    const user = newUser();
    const api = stubApi(201, [withSpare]);
    renderFlow();
    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    await screen.findByRole("region", { name: /spare/i });
    await whileStoreIsBusy(async () => {
      await enterTreads(user);
      for (const d of ["8", "0", "0"]) await user.click(screen.getByRole("button", { name: d }));
      await user.click(screen.getByRole("button", { name: /no spare on this unit/i }));
      await new Promise((resolve) => setTimeout(resolve, PRESSURE_FINISH_DELAY_MS + 150));
    });

    const body = await submitted(user, api);
    expect(body.readings).toMatchObject([{ position_id: "p1" }]);
    expect(body.absent_spares).toEqual([{ vehicle_id: "v1", position_id: "s1" }]);
  }, 15000);

  it("holds a No spare that did not save through a later save of that cell", async () => {
    const user = newUser();
    const api = stubApi(201, [withSpare]);
    renderFlow();
    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    await screen.findByRole("region", { name: /spare/i });
    await whileSavesFail(() =>
      user.click(screen.getByRole("button", { name: /no spare on this unit/i })),
    );
    expect(await screen.findByRole("heading", { name: "1 of 1 done" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /^Spare/ }));
    await user.click(screen.getByRole("button", { name: "Not the tyre I expected" }));
    await user.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(async () =>
      expect((await loadDraft())?.positions[cellKey("v1", "s1")]?.tyreDiffers).toBe(true),
    );

    const body = await submitted(user, api);
    expect(body.absent_spares).toEqual([{ vehicle_id: "v1", position_id: "s1" }]);
  }, 15000);

  it("gives way to what another tab saved later on the same tyre", async () => {
    const user = newUser();
    const api = stubApi(201, [twoPositions]);
    renderFlow();
    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await user.click(await screen.findByRole("button", { name: /^Position 1,/ }));
    await whileSavesFail(async () => {
      await user.click(screen.getByRole("button", { name: "1" }));
      await user.click(screen.getByRole("button", { name: "Close" }));
    });
    await savePosition({ ...stored, treads: [9, 9, 9] });
    await user.click(screen.getByRole("button", { name: /^Position 2,/ }));
    await enterReadings(user);

    const body = await submitted(user, api);
    expect(body.readings).toMatchObject([
      { position_id: "p1", treads: [9, 9, 9] },
      { position_id: "p2", treads: [13, 13, 14] },
    ]);
  }, 15000);
});

describe("an inspection sent or discarded in another window (TYRE-543)", () => {
  const ENDED =
    "The inspection you had open here was sent or discarded in another window. Anything you entered after that was not kept.";
  const OTHER = "An inspection for another vehicle is still open on this phone.";

  async function otherWindowStartsV9(): Promise<Draft> {
    await clearDraft();
    return startDraft({
      driverSubject: DRIVER,
      vehicleId: "v9",
      taskId: null,
      startedAt: HELD_AT,
      fleetNumber: "BAC100SP",
    });
  }

  async function startAndCaptureOne(user: UserEvent) {
    renderFlow();
    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    await screen.findByRole("region", { name: "Position 2" });
  }

  async function expectOnlyV9(other: Draft) {
    expect(await screen.findByText(ENDED)).toBeInTheDocument();
    expect(await screen.findByText(new RegExp(OTHER))).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to it" })).toHaveAttribute("href", "/capture/v9");
    expect(screen.queryByText(DEGRADED)).toBeNull();
    expect(await loadDraft()).toEqual(other);
    expect(await db.table("outbox").count()).toBe(0);
  }

  it("saves no reading into the one that is open now", async () => {
    const user = newUser();
    stubApi(201, [twoPositions]);
    await startAndCaptureOne(user);
    const other = await otherWindowStartsV9();
    await user.click(screen.getByRole("button", { name: "1" }));
    await expectOnlyV9(other);
  }, 15000);

  it("says so before the driver goes on to the trailer that is still due", async () => {
    const user = newUser();
    const client = testQueryClient();
    stubApi(201, [rigMotive, trailer], null, [k1, k3]);
    renderRouted("/capture/v1?taskId=k3", client);
    await startButton();
    await user.click(screen.getByRole("checkbox", { name: /BAC711TR/ }));
    await user.click(await startButton());
    await walkAround();
    await capturePosition(user);

    await clearDraft();
    const alone: CaptureContext = { ...trailer, combination: null };
    stubApi(201, [rigMotive, alone], null, [{ ...k3, captureVehicleId: "v2" }]);
    await act(() => client.refetchQueries({ queryKey: myTasksQuery().queryKey }));
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    await user.type(await screen.findByLabelText(/comment/i), "x");

    expect(await screen.findByRole("link", { name: "My inspections" })).toHaveAttribute(
      "href",
      "/my",
    );
    expect(screen.getByText(ENDED)).toBeInTheDocument();
    expect(screen.queryByText(/^REPLACE/)).toBeNull();
  }, 15000);

  it("saves no comment into it", async () => {
    const user = newUser();
    stubApi(201, [twoPositions]);
    await startAndCaptureOne(user);
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    const other = await otherWindowStartsV9();
    await user.type(screen.getByLabelText(/comment/i), "x");
    await expectOnlyV9(other);
  }, 15000);

  it("says so when Submit finds it gone", async () => {
    const user = newUser();
    stubApi(201, [twoPositions]);
    await startAndCaptureOne(user);
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    const other = await otherWindowStartsV9();
    await user.click(screen.getByRole("button", { name: /submit inspection/i }));
    await expectOnlyV9(other);
  }, 15000);

  it("does not discard the one that is open now", async () => {
    const user = newUser();
    stubApi(201, [twoPositions]);
    await startAndCaptureOne(user);
    await user.click(screen.getByRole("button", { name: "Close" }));
    const other = await otherWindowStartsV9();
    await user.click(screen.getByRole("button", { name: /discard this inspection/i }));
    await user.click(screen.getByRole("button", { name: "Discard" }));
    await expectOnlyV9(other);
  }, 15000);

  it("files no photograph under it", async () => {
    const user = newUser();
    const photos = { photoRequirement: "optional", photoMaxPerPosition: 2 };
    const config = {
      ...context.config,
      ...photos,
      photoMaxDimensionPx: 1600,
      photoJpegQualityPct: 70,
    };
    stubApi(201, [{ ...twoPositions, config }]);
    await startAndCaptureOne(user);
    const other = await otherWindowStartsV9();
    const input = document.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error("no camera input");
    fireEvent.change(input, { target: { files: [new File(["x"], "a.jpg")] } });
    await expectOnlyV9(other);
    expect(await photoTable().count()).toBe(0);
  }, 15000);

  it("drops the notice once the driver works on the one that is open now", async () => {
    const user = newUser();
    stubApi(201, [twoPositions]);
    await startAndCaptureOne(user);
    await clearDraft();
    await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v1",
      taskId: null,
      startedAt: HELD_AT,
      fleetNumber: "BAC039SP",
    });
    await user.click(screen.getByRole("button", { name: "1" }));
    expect(await screen.findByText(ENDED)).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "0 of 2 done" })).toBeInTheDocument();
    await capturePosition(user);
    expect(await screen.findByRole("heading", { name: "1 of 2 done" })).toBeInTheDocument();
    expect(screen.queryByText(ENDED)).toBeNull();
  }, 15000);

  it("does not take a second tap on Discard for another window", async () => {
    const user = newUser();
    stubApi(201, [twoPositions]);
    await startAndCaptureOne(user);
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("button", { name: /discard this inspection/i }));
    const discard = screen.getByRole("button", { name: "Discard" });
    fireEvent.click(discard);
    fireEvent.click(discard);
    expect(await screen.findByRole("button", { name: /start inspection/i })).toBeInTheDocument();
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByText(ENDED)).toBeNull();
  }, 15000);

  it("offers Start when nothing is open now, and drops the notice once started", async () => {
    const user = newUser();
    stubApi(201, [twoPositions]);
    await startAndCaptureOne(user);
    await clearDraft();
    await user.click(screen.getByRole("button", { name: "1" }));
    expect(await screen.findByText(ENDED)).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    expect(await screen.findByRole("heading", { name: "0 of 2 done" })).toBeInTheDocument();
    expect(screen.queryByText(ENDED)).toBeNull();
    expect(screen.queryByText(DEGRADED)).toBeNull();
  }, 15000);
});

describe("the cited task at Start (TYRE-319, the owner's answer 3)", () => {
  const kt: MyTask = { ...k3, id: "kt", dueAt: "2026-12-02T21:59:59Z" };

  it("case 1: the link's towed unit, ticked, is cited", async () => {
    const user = newUser();
    stubApi(201, [rigMotive, trailer], null, [kt]);
    renderScoped("kt");

    await user.click(await startButton());
    await walkAround();
    expect((await loadDraft())?.taskId).toBe("kt");
  });

  it("case 2: with it unticked, the earliest ticked task on this route is cited", async () => {
    const user = newUser();
    stubApi(201, [rigMotive, trailer], null, [kt, k2, k1]);
    renderScoped("kt");

    await user.click(await screen.findByRole("checkbox", { name: /BAC711TR/ }));
    await user.click(await startButton());
    await walkAround();
    expect((await loadDraft())?.taskId).toBe("k1");
  });

  it("case 3: nothing ticked carries a task, so Start is not offered until it is ticked again", async () => {
    const user = newUser();
    stubApi(201, [rigMotive, trailer], null, [kt]);
    renderScoped("kt");

    await startButton();
    await user.click(screen.getByRole("checkbox", { name: /BAC711TR/ }));
    expect(
      screen.getByText(
        "This inspection is for BAC711TR. Tick it to inspect it, or tell your fleet office it is not attached.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /start inspection/i })).toBeNull();

    await user.click(screen.getByRole("checkbox", { name: /BAC711TR/ }));
    await startButton();
  });

  it("the other vehicle's Go to it carries that draft's task", async () => {
    await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v9",
      taskId: "k9",
      startedAt: HELD_AT,
      fleetNumber: "BAC100SP",
    });
    stubApi(201, [context], null, [k1]);
    renderScoped("k1");

    expect(await screen.findByRole("link", { name: "Go to it" })).toHaveAttribute(
      "href",
      "/capture/v9?taskId=k9",
    );
  });

  it("the other vehicle's Go to it opens that draft inside the app, with no page load", async () => {
    const user = newUser();
    await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v2",
      taskId: null,
      startedAt: HELD_AT,
      fleetNumber: "BAC711TR",
    });
    stubApi(201, [context, trailer]);
    renderWithActor(
      <FreshPageRoutes>
        <Route path="/capture/:vehicleId" element={<CaptureRoute />} />
      </FreshPageRoutes>,
      {
        capabilities: ["CaptureInspection"],
        withRouter: true,
        initialEntries: ["/capture/v1"],
      },
    );

    await user.click(await screen.findByRole("link", { name: "Go to it" }));
    expect(await screen.findByRole("heading", { name: "0 of 2 done" })).toBeInTheDocument();
  });
});

describe("the start line on a resumed inspection", () => {
  it("a resumed inspection says when it started, in the fleet's time, on the walk-around and the review", async () => {
    const user = newUser();
    const want = `Started ${formatTenantInstant(HELD_AT, "Asia/Kolkata")}`;
    expect(want).not.toBe(`Started ${formatTenantInstant(HELD_AT, "UTC")}`);
    await holdDraft();
    stubApi();
    renderFlow({
      actor: { timezone: "Asia/Kolkata" },
    });

    expect(await screen.findByText(want)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    expect(await screen.findByText(want)).toBeInTheDocument();
  });

  it("an inspection started in this visit shows no start line", async () => {
    const user = newUser();
    stubApi();
    renderFlow();

    await user.click(await startButton());
    await walkAround();
    expect(screen.queryByText(/^Started /)).toBeNull();
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    await screen.findByRole("heading", { name: "Review" });
    expect(screen.queryByText(/^Started /)).toBeNull();
  });
});

describe("the warnings a closed tyre sheet leaves in the draft (TYRE-448)", () => {
  const worn: CaptureContext = {
    ...context,
    positions: [{ ...context.positions[0], previousGoverningMm: null, previousReadingAt: null }],
    config: {
      ...context.config,
      photoRequirement: "on_exception",
      photoMaxPerPosition: 2,
      photoMaxDimensionPx: 1600,
      photoJpegQualityPct: 70,
    },
  };
  const stored = async () =>
    ((await loadDraft())?.positions[cellKey("v1", "p1")]?.warnings ?? []).map((w) => [
      w.code,
      w.response,
    ]);

  it("records FR-INS-036 and the photo ask unanswered when a worn tyre closes before its pressure", async () => {
    const user = newUser();
    stubApi(201, [worn]);
    renderFlow();
    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await user.click(await screen.findByRole("button", { name: /^Position 1,/ }));
    for (const d of ["3", "3", "3"]) {
      await user.click(screen.getByRole("button", { name: d }));
      await user.click(screen.getByRole("button", { name: /next ›/i }));
    }
    await waitFor(() =>
      expect(screen.getByLabelText("Pressure")).toHaveAttribute("aria-current", "true"),
    );
    await user.click(screen.getByRole("button", { name: "Close" }));

    await waitFor(async () =>
      expect(await stored()).toEqual([
        ["FR-INS-036", null],
        ["FR-INS-039", null],
      ]),
    );
  }, 15000);

  it("drops a reopened tyre's answered warnings once its readings are corrected", async () => {
    const user = newUser();
    stubApi(201, [worn]);
    await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v1",
      taskId: null,
      startedAt: new Date().toISOString(),
      fleetNumber: "BAC039SP",
    });
    await savePosition({
      positionId: "p1",
      vehicleId: "v1",
      tyreId: "ty1",
      treads: [3, 3, 3],
      pressureKpa: 800,
      pressureTemperature: "UNKNOWN",
      damageType: null,
      tyreDiffers: false,
      note: null,
      seconds: 5,
      warnings: [
        { code: "FR-INS-036", enteredValue: "3", response: "ACKNOWLEDGED" },
        { code: "FR-INS-039", enteredValue: null, response: "ACKNOWLEDGED" },
      ],
    });
    renderFlow();
    await user.click(await screen.findByRole("button", { name: /^Position 1,/ }));
    await user.click(screen.getByLabelText("Tread reading 1 of 3"));
    for (let i = 0; i < 3; i++) {
      for (const d of ["1", "2"]) await user.click(screen.getByRole("button", { name: d }));
      const next = i < 2 ? `Tread reading ${i + 2} of 3` : "Pressure";
      await waitFor(() =>
        expect(screen.getByLabelText(next)).toHaveAttribute("aria-current", "true"),
      );
    }
    await user.click(screen.getByRole("button", { name: "Close" }));

    await waitFor(async () =>
      expect((await loadDraft())?.positions[cellKey("v1", "p1")]?.treads).toEqual([12, 12, 12]),
    );
    expect(await stored()).toEqual([]);
  }, 15000);
});

describe("after an inspection is submitted", () => {
  const notYetDue: MyTask = { ...k2, dueAt: "2099-01-01T21:59:59Z" };
  const sendsOnce = (api: ReturnType<typeof stubApi>) =>
    api.mock.calls.filter(([, init]) => init?.method === "POST").length;

  function renderApp(
    tasks: MyTask[] | undefined,
    client = testQueryClient(),
    at = "/capture/v1?taskId=k1",
  ) {
    if (tasks) client.setQueryData(myTasksQuery().queryKey, tasks);
    renderWithActor(
      <ThemeContext value={sandboxTheme}>
        <Chrome>
          <FreshPageRoutes>
            <Route path="/capture/:vehicleId" element={<CaptureRoute />} />
            <Route
              path="/my"
              element={
                <>
                  <DriverHome />
                  <Link to="/capture/v1?taskId=k2">Open it again</Link>
                </>
              }
            />
          </FreshPageRoutes>
        </Chrome>
      </ThemeContext>,
      {
        capabilities: ["CaptureInspection"],
        withRouter: true,
        initialEntries: [at],
        actor: { role: "DRIVER", scope: "DEPOT" },
        client,
      },
    );
    return client;
  }

  async function submitIt(user: UserEvent) {
    await user.click(await startButton());
    await capturePosition(user);
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    await user.click(screen.getByRole("button", { name: /submit inspection/i }));
  }

  const backToMine = (user: UserEvent) =>
    user.click(within(screen.getByRole("main")).getByRole("link", { name: "My inspections" }));

  const goOffline = () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    onlineManager.setOnline(false);
  };

  const later = { ...context, lastOdometerKm: 412999 };

  afterEach(() => onlineManager.setOnline(true));

  it("My inspections no longer offers the task or another due on the same unit, before the list has been read again", async () => {
    const user = newUser();
    const alsoDue: MyTask = { ...k1, id: "k0", dueAt: "2020-01-01T21:59:59Z" };
    stubApi(201, [context], null, "pending");
    renderApp([alsoDue, k1, notYetDue]);
    await submitIt(user);
    await screen.findByRole("heading", { name: "Inspection sent" });

    await backToMine(user);
    const links = await screen.findAllByRole("link", { name: /^BAC039SP, due / });
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["/capture/v1?taskId=k2"]);
  }, 15000);

  it("My inspections no longer offers the task with no signal", async () => {
    const user = newUser();
    stubApi(201, [context], null, [k1, notYetDue]);
    renderApp(undefined);
    await startButton();
    goOffline();
    await submitIt(user);
    await screen.findByRole("heading", { name: "Inspection saved" });

    await backToMine(user);
    const links = await screen.findAllByRole("link", { name: /^BAC039SP, due / });
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["/capture/v1?taskId=k2"]);
  }, 15000);

  it("My inspections and its link do not offer the task while the server holds the inspection", async () => {
    const user = newUser();
    stubApi(500, [context], null, [k1, notYetDue]);
    const client = renderApp(undefined);
    await submitIt(user);
    await screen.findByRole("heading", { name: "Inspection saved" });

    await backToMine(user);
    await act(() => client.refetchQueries({ queryKey: myTasksQuery().queryKey }));
    expect(client.getQueryData(myTasksQuery().queryKey)).toEqual([k1, notYetDue]);
    const links = await screen.findAllByRole("link", { name: /^BAC039SP, due / });
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["/capture/v1?taskId=k2"]);
  }, 15000);

  const offeredLinks = async () =>
    (await screen.findAllByRole("link", { name: /, due / })).map((l) => l.getAttribute("href"));

  it("a rig inspection that waits to send answers what is due on each unit it read, and nothing due later", async () => {
    const user = newUser();
    const onTheTrailer = { ...k3, dueAt: "2020-01-01T21:59:59Z" };
    const laterOnTheTrailer = { ...k3, id: "k4", dueAt: notYetDue.dueAt };
    stubApi(500, [rigMotive, trailer], null, [k1, onTheTrailer, laterOnTheTrailer, k9]);
    renderApp(undefined);
    await user.click(await startButton());
    for (const unit of ["v1", "v2"]) {
      const first = unit === "v1" ? /^Position 1,/ : /^Position 2,/;
      await user.click(await screen.findByRole("button", { name: first }));
      await enterReadings(user);
    }
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    await user.click(screen.getByRole("button", { name: /submit inspection/i }));
    await screen.findByRole("heading", { name: "Inspection saved" });

    await backToMine(user);
    expect(await offeredLinks()).toEqual(["/capture/v1?taskId=k4", "/capture/v9?taskId=k9"]);
  }, 15000);

  it("the link to a task whose inspection waits to send opens nothing to start", async () => {
    const user = newUser();
    stubApi(500, [context], null, [k1]);
    const client = renderApp(undefined);
    await submitIt(user);
    await screen.findByRole("heading", { name: "Inspection saved" });
    cleanup();

    renderApp(undefined, client);
    expect(await screen.findByText(NOTHING_DUE)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /start inspection/i })).toBeNull();
  }, 15000);

  function holdListReads() {
    const landings: (() => void)[] = [];
    const api = stubApi(201, [context], null, [k1, notYetDue]);
    const answer = api.getMockImplementation()!;
    api.mockImplementation(async (url, init) => {
      if (url.startsWith("/api/my/tasks")) {
        await new Promise<void>((resolve) => landings.push(resolve));
      }
      return answer(url, init);
    });
    return { api, landings };
  }

  it("a list read that began before the send does not offer the sent task again when it lands", async () => {
    const user = newUser();
    stubApi(201, [context], null, [k1, notYetDue]);
    const client = renderApp(undefined);
    await startButton();
    goOffline();
    await submitIt(user);
    await screen.findByRole("heading", { name: "Inspection saved" });
    await backToMine(user);
    expect(await offeredLinks()).toEqual(["/capture/v1?taskId=k2"]);

    const { api, landings } = holdListReads();
    act(() => onlineManager.setOnline(true));
    void client.refetchQueries({ queryKey: myTasksQuery().queryKey });
    await waitFor(() => expect(landings).toHaveLength(1));
    await act(() => flushOutbox({ ignoreBackoff: true }));
    expect(sendsOnce(api)).toBe(1);
    await waitFor(() => expect(landings).toHaveLength(2));

    await act(async () => {
      landings[0]();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(await offeredLinks()).toEqual(["/capture/v1?taskId=k2"]);
  }, 15000);

  it("the first list read, begun before the send, gives way to one that begins after it", async () => {
    await db.table("outbox").put(
      heldInspection("held-1", {
        nextAttemptAt: Date.now() + 60_000,
        payload: { task_id: "k1" },
      }),
    );
    const { api, landings } = holdListReads();
    renderApp(undefined, testQueryClient(), "/my");
    await waitFor(() => expect(landings).toHaveLength(1));
    await act(() => flushOutbox({ ignoreBackoff: true }));
    expect(sendsOnce(api)).toBe(1);
    await waitFor(() => expect(landings).toHaveLength(2));

    await act(async () => {
      landings[0]();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.queryByRole("link", { name: /, due / })).toBeNull();
  }, 15000);

  it("the next Start reads the vehicle again once the inspection was sent", async () => {
    const user = newUser();
    stubApi(201, [context], null, [k1, notYetDue]);
    renderApp(undefined);
    await submitIt(user);
    await screen.findByRole("heading", { name: "Inspection sent" });

    stubApi(201, [later], null, [notYetDue]);
    await backToMine(user);
    await user.click(screen.getByRole("link", { name: "Open it again" }));
    expect(await screen.findByText("Last reading 412,999 km")).toBeInTheDocument();
  }, 15000);

  it("the next Start reads the vehicle again when the inspection was sent after the signal returned", async () => {
    const user = newUser();
    stubApi(201, [context], null, [k1, notYetDue]);
    renderApp(undefined);
    await startButton();
    goOffline();
    await submitIt(user);
    await screen.findByRole("heading", { name: "Inspection saved" });

    const before = stubApi(201, [context], null, [notYetDue]);
    await act(async () => {
      onlineManager.setOnline(true);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(() => flushOutbox({ ignoreBackoff: true }));
    expect(sendsOnce(before)).toBe(1);

    stubApi(201, [later], null, [notYetDue]);
    await backToMine(user);
    await user.click(screen.getByRole("link", { name: "Open it again" }));
    expect(await screen.findByText("Last reading 412,999 km")).toBeInTheDocument();
  }, 15000);

  it("the next Start reads the vehicle again when an earlier read lands after the send", async () => {
    const user = newUser();
    stubApi(201, [context], null, [k1, notYetDue]);
    const client = renderApp(undefined);
    await startButton();
    goOffline();
    await submitIt(user);
    await screen.findByRole("heading", { name: "Inspection saved" });
    await backToMine(user);

    let land: () => void = () => undefined;
    const api = stubApi(201, [context], null, [notYetDue]);
    const answer = api.getMockImplementation()!;
    api.mockImplementation(async (url, init) => {
      if (url.startsWith("/api/capture/vehicles/")) {
        await new Promise<void>((resolve) => (land = resolve));
      }
      return answer(url, init);
    });
    act(() => onlineManager.setOnline(true));
    void client.refetchQueries({ queryKey: captureContextKey("v1"), type: "all" });
    await inFlight(client, "v1");
    await act(() => flushOutbox({ ignoreBackoff: true }));
    expect(sendsOnce(api)).toBe(1);
    land();
    await waitFor(() =>
      expect(client.getQueryState(captureContextKey("v1"))?.fetchStatus).toBe("idle"),
    );

    stubApi(201, [later], null, [notYetDue]);
    await user.click(screen.getByRole("link", { name: "Open it again" }));
    expect(await screen.findByText("Last reading 412,999 km")).toBeInTheDocument();
  }, 15000);

  async function sendTheQueued() {
    act(() => onlineManager.setOnline(true));
    await act(() => flushOutbox({ ignoreBackoff: true }));
  }

  it("a Start already open reads the vehicle again once the queued inspection is sent, and keeps the typed digits", async () => {
    const user = newUser();
    stubApi(201, [context], null, [k1, notYetDue]);
    renderApp(undefined);
    await startButton();
    goOffline();
    await submitIt(user);
    await screen.findByRole("heading", { name: "Inspection saved" });
    await backToMine(user);
    await user.click(screen.getByRole("link", { name: "Open it again" }));
    await startButton();
    for (const d of "412500") await user.click(screen.getByRole("button", { name: d }));

    const api = stubApi(201, [later], null, [notYetDue]);
    await sendTheQueued();
    expect(sendsOnce(api)).toBe(1);

    expect(await screen.findByText("Last reading 412,999 km")).toBeInTheDocument();
    expect(screen.getByText("412,500", { selector: "p" })).toBeInTheDocument();
    expect(screen.getByText("Lower than the last recorded 412,999 km.")).toBeInTheDocument();
    expect(await startButton()).toBeDisabled();
  }, 15000);

  async function openStartWhileTheRigWaits(user: UserEvent) {
    stubApi(201, [rigMotive, trailer], null, [k1, notYetDue]);
    renderApp(undefined);
    await startButton();
    goOffline();
    await submitIt(user);
    await screen.findByRole("heading", { name: "Inspection saved" });
    await backToMine(user);
    await user.click(screen.getByRole("link", { name: "Open it again" }));
    await startButton();
  }

  it("a Start already open reads every ticked unit again once the queued rig inspection is sent, and waits for them", async () => {
    const user = newUser();
    await openStartWhileTheRigWaits(user);

    let land: () => void = () => undefined;
    const api = stubApi(201, [rigMotive, trailer], null, [notYetDue]);
    const answer = api.getMockImplementation()!;
    api.mockImplementation(async (url, init) => {
      if (url === "/api/capture/vehicles/v2") {
        await new Promise<void>((resolve) => (land = resolve));
      }
      return answer(url, init);
    });
    await sendTheQueued();
    await waitFor(() =>
      expect(contextReads(api).sort()).toEqual([
        "/api/capture/vehicles/v1",
        "/api/capture/vehicles/v2",
      ]),
    );

    await waitFor(async () => expect(await startButton()).toHaveAttribute("aria-busy", "true"));
    await user.click(await startButton());
    expect(await loadDraft()).toBeUndefined();

    await act(async () => {
      land();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await user.click(await startButton());
    expect(await walkAround()).toBeInTheDocument();
  }, 15000);

  it("a unit that leaves the rig while Start is open is not recorded as coupled", async () => {
    const user = newUser();
    await openStartWhileTheRigWaits(user);
    const tick = () => screen.getByRole("checkbox", { name: /BAC711TR/ });
    await user.click(tick());
    await user.click(tick());

    stubApi(201, [context], null, [notYetDue]);
    await sendTheQueued();
    await waitFor(() => expect(screen.queryByRole("checkbox", { name: /BAC711TR/ })).toBeNull());
    await user.click(await startButton());
    await walkAround();
    expect((await loadDraft())?.observedMemberVehicleIds).toEqual(["v1"]);
  }, 15000);

  it("a rig's sent inspection has the next Start read every unit on it again", async () => {
    const user = newUser();
    stubApi(201, [rigMotive, trailer], null, [k1, notYetDue]);
    renderApp(undefined);
    await submitIt(user);
    await screen.findByRole("heading", { name: "Inspection sent" });

    const api = stubApi(201, [rigMotive, trailer], null, [notYetDue]);
    await backToMine(user);
    await user.click(screen.getByRole("link", { name: "Open it again" }));
    await startButton();
    await waitFor(() =>
      expect(contextReads(api).sort()).toEqual([
        "/api/capture/vehicles/v1",
        "/api/capture/vehicles/v2",
      ]),
    );
  }, 15000);

  it("My inspections reads its list again when a queued inspection is sent while it is open", async () => {
    const user = newUser();
    stubApi(201, [context], null, [k1, notYetDue]);
    const client = renderApp(undefined);
    await startButton();
    goOffline();
    await submitIt(user);
    await screen.findByRole("heading", { name: "Inspection saved" });
    await backToMine(user);
    stubApi(201, [context], null, "failed");
    act(() => onlineManager.setOnline(true));
    await waitFor(() =>
      expect(client.getQueryState(myTasksQuery().queryKey)?.fetchStatus).toBe("idle"),
    );

    const api = stubApi(201, [context], null, [k9]);
    await act(() => flushOutbox({ ignoreBackoff: true }));
    expect(sendsOnce(api)).toBe(1);
    expect(await screen.findByRole("link", { name: /^BAC100SP, due / })).toBeInTheDocument();
  }, 15000);

  it("every office read that an inspection changes is read again after a send", async () => {
    const user = newUser();
    stubApi(201, [context], null, [k1, notYetDue]);
    const client = renderApp(undefined);
    const keys = [
      ...dashboardRefreshKeys("default"),
      unitKey("v1"),
      unitConditionKey("v1"),
      unitInspectionsKey("v1"),
      unitInspectionKey("v1", "i1"),
      unitTasksKey("v1"),
      tripBlockersKey("v1", []),
      exceptionRecordKey("default", "x1"),
      tyreHistoryKey("default", "t1"),
      observationsKey("default"),
      tyreDifferencesKey("default"),
    ];
    for (const key of keys) client.setQueryData(key, {});
    await submitIt(user);
    await screen.findByRole("heading", { name: "Inspection sent" });
    expect(keys.filter((key) => client.getQueryState(key)?.isInvalidated !== true)).toEqual([]);
  }, 15000);

  it("a dashboard on screen reads its figures again after a send", async () => {
    const user = newUser();
    const api = stubApi(201, [context], null, [k1, notYetDue]);
    const answer = api.getMockImplementation()!;
    let land!: () => void;
    const landing = new Promise<void>((resolve) => (land = resolve));
    api.mockImplementation(async (url, init) => {
      if (init?.method === "POST") await landing;
      return answer(url, init);
    });
    const client = testQueryClient();
    const read = vi.fn(() => Promise.resolve({}));
    const [queryKey] = dashboardRefreshKeys("default");
    const onScreen = new QueryObserver(client, { queryKey, queryFn: read });
    const leave = onScreen.subscribe(() => undefined);
    renderApp(undefined, client);
    await submitIt(user);
    expect(read).toHaveBeenCalledTimes(1);
    land();
    await screen.findByRole("heading", { name: "Inspection sent" });
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    leave();
  }, 15000);
});
