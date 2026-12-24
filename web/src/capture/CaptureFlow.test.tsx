import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { focusManager, onlineManager, QueryClient } from "@tanstack/react-query";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import Dexie from "dexie";

import { Link, Route, Routes, useLocation, useNavigate, useNavigationType } from "react-router";

import { clearDevActorId, setDevActorId } from "../api/devTenant";
import { myTasksQuery, type MyTask } from "../driver/driver.data";
import {
  captureContext,
  heldPhoto,
  renderWithActor,
  respond,
  stubObjectUrls,
  testQueryClient,
} from "../test/fixtures";
import { markSpareAbsent, savePosition } from "../test/draftStore";
import { expectNothingForbiddenSpoken } from "../test/spoken";
import { RouteTitle } from "../shell/RouteTitle";
import { deriveBrandTheme } from "../theme/derive";
import { ThemeContext } from "../theme/themeContext";
import { formatTenantDate, formatTenantInstant } from "../time/tenantTime";
import { CaptureRoute } from "../routes";
import { CaptureFlow } from "./CaptureFlow";
import type { CaptureContext } from "./captureContext";
import { captureContextQuery } from "./captureContext";
import { clearDraft, db, loadDraft, startDraft, type Draft, type DraftPosition } from "./draft";
import { listOutbox } from "./outbox";
import { photoTable } from "./photoQueue";
import { readStorageFaults, writeFailed } from "./storageFaults";

const DRIVER = "oid-driver-1";

// CaptureFlow uses useCaptureContext -> useQuery, so an unwrapped render
// throws before any assertion runs. retry:false matters too: the default
// three retries would make the "refuses to start" test wait them out.
function renderFlow() {
  return renderWithActor(<CaptureFlow vehicleId="v1" taskId={null} />);
}

// One position, so the flow reaches review in a handful of clicks. Copy the
// full shape from captureContext.test.ts; only the parts the flow reads are
// spelled out here.
const context: CaptureContext = captureContext();

// The active-cell assertion below is vacuous on a one-position rig: "no other
// cell is marked" needs another cell to exist.
const twoPositions: CaptureContext = {
  ...context,
  positions: [context.positions[0], { ...context.positions[0], id: "p2", code: "2", sequence: 2 }],
};

// A rig: what a CONTROLLER coupled up, pre-ticked for the driver to confirm
// (FR-INS-062). The trailer's two positions are what make the completeness
// denominator below distinguishable from the motive unit's own count.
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
  // The SAME position ids as the motive unit, deliberately. app.position rows
  // belong to an axle configuration and not to a vehicle, so two like units on
  // one rig share every id. The register cannot produce the distinct-id shape,
  // and a fixture that used one would let a collision between units pass
  // unseen while looking like better coverage.
  positions: [
    { ...context.positions[0], vehicleId: "v2", code: "1", sequence: 1 },
    { ...context.positions[0], id: "p2", vehicleId: "v2", code: "2", sequence: 2 },
  ],
};

// TYRE-155: one running position plus one spare, so the flow's own advance
// lands the driver on the spare sheet the moment the running position is
// done. The "no spare" tap is then the one action left before review.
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

// One position, and it is the spare, so a draft on this unit can hold an
// absent-spare mark with nothing captured at all, which is exactly the case
// lostWords has to name rather than read as empty (TYRE-146).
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

// GET the context of whichever unit was asked for, POST the inspection. Routed
// on method and on the vehicle in the path, so neither the order the component
// calls in nor which unit it asks for first decides whether the test passes.
// GET /api/my/tasks is answered from myTasks: "pending" never settles and
// "failed" rejects as a dead network does.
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

// Every capture context GET the flow made, in order.
function contextReads(api: ReturnType<typeof stubApi>): string[] {
  return api.mock.calls
    .filter(([url, init]) => init?.method !== "POST" && url.startsWith("/api/capture/vehicles/"))
    .map(([url]) => url);
}

// Real timers throughout: CaptureFlow writes to IndexedDB on every keystroke
// (FR-OFF-005) and Dexie completes on a real setTimeout, so fake timers
// deadlock every write (docs/lessons.md, "Fake timers deadlock IndexedDB").
// Each step waits for the settle's own effect (aria-current), not a tick count.
async function capturePosition(user: UserEvent) {
  await user.click(await screen.findByRole("button", { name: /^Position 1,/ }));
  await enterReadings(user);
}

// Into the sheet that is open.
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
  // A position with nothing to flag finishes off the pressure field; a
  // warned one waits for the FR-INS-040 response tap. Either way the open
  // sheet must go: next outstanding, or back to the diagram.
  const answer = screen.queryByRole("button", { name: /seen it ›/i });
  if (answer) await user.click(answer);
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: /done ›|seen it ›/i })).toBeNull(),
  );
}

beforeEach(async () => {
  await db.open();
  await clearDraft();
  // A permanently refused entry is left in the queue on purpose (FR-OFF-013),
  // so without this the 409 test's own leftover decides the next test's count.
  await db.table("outbox").clear();
  setDevActorId(DRIVER);
});

afterEach(async () => {
  clearDevActorId();
  vi.unstubAllGlobals();
  // The storage-failure tests spy on Dexie's own methods; a leaked spy would
  // fail the next block somewhere with no connection to its cause.
  vi.restoreAllMocks();
  await clearDraft();
  await db.table("outbox").clear();
  await db.table("photos").clear();
});

const newUser = () => userEvent.setup();

describe("CaptureFlow", () => {
  // NFR-AVL-002: starting requires the server. A driver must not start
  // against reference data that never arrived, or every threshold is
  // missing and every warning silently never fires.
  it("refuses to start when the reference data has not loaded", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    renderFlow();

    expect(await screen.findByRole("alert")).toHaveTextContent(/connect|signal|load/i);
    expect(screen.queryByRole("button", { name: /start inspection/i })).toBeNull();
    // The storage alert's own retry can render at the same time (see the
    // stacked test below), so this one has to name its own action.
    expect(screen.getByRole("button", { name: /reload vehicle/i })).toBeInTheDocument();
  });

  // WCAG 2.4.2, TYRE-457: the tab names the vehicle being inspected.
  it("names the vehicle being inspected in the document title", async () => {
    const branding = { displayName: "Sandbox Fleet", primaryColor: "#E2202A", logoUrl: null };
    stubApi(201);
    renderWithActor(
      <ThemeContext value={{ branding, theme: deriveBrandTheme(branding.primaryColor) }}>
        <RouteTitle page="Inspection">
          <CaptureFlow vehicleId="v1" taskId={null} />
        </RouteTitle>
      </ThemeContext>,
    );
    await waitFor(() => expect(document.title).toBe("Inspection, Sandbox Fleet"));
    await waitFor(() =>
      expect(document.title).toBe(`Inspection of ${context.fleetNumber}, Sandbox Fleet`),
    );
  });

  // NFR-USE-010: success is stated, not implied.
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

  // TYRE-152: Send acknowledges the inspection through attemptSend, so the
  // flow sends its photographs after it, and the Done screen never waits on
  // them.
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
      lastError: null,
    });
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    await user.click(screen.getByRole("button", { name: /submit inspection/i }));

    expect(await screen.findByRole("status")).toHaveTextContent(/sent|recorded/i);
    await vi.waitFor(() => expect(calls).toContain("PUT"));
    expect(calls.indexOf("PUT")).toBeGreaterThan(calls.indexOf("POST"));
    releasePut(new Response(JSON.stringify({ photoId: "x" }), { status: 201 }));
    await vi.waitFor(async () => expect(await photoTable().count()).toBe(0));
  });

  // FR-OFF-013 and FR-OFF-014 together: a permanent refusal is presented with
  // something to act on, and the readings are still on the device.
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

  // FR-INS-038's window is the one refusal a driver resolves by naming that
  // vehicle to the office; naming the wrong one sends them to argue about an
  // inspection that never happened (NFR-USE-005).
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

  // NFR-USE-011/FR-OFF-006: a remount is a reload and finds the work with
  // its numbers, not just its progress. This one stays on the diagram since
  // its one position is already complete.
  it("resumes an in-progress inspection after a remount", async () => {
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

  // U148: a resumed draft reads its units through the window its submit is
  // judged over, so a trip that ended while it sat on the phone does not
  // strand it. Every read waits for the draft load, so none goes at now.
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

  // FR-OFF-001, rule 7: a remount reads through the draft's startedAt, a key
  // the first mount never cached. Offline the query pauses, so without a seed
  // from the at-now entry the capture sticks on "Loading…" until signal.
  it.each([
    ["a solo unit", [context], /^Position 1,/],
    ["a rig", [rigMotive, trailer], /, BAC711TR, /],
  ])(
    "remounts %s offline on the cached context",
    async (_name, served, cell) => {
      const user = newUser();
      stubApi(201, served);
      const client = testQueryClient();
      const mount = () => renderWithActor(<CaptureFlow vehicleId="v1" taskId={null} />, { client });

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

  // FR-OFF-001: the signal can go once the context has loaded, and
  // capture.spec.ts cuts it at exactly this point. Start must not change
  // the read's key, or the capture screen waits on a fetch that cannot land.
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

  // TYRE-148, the other half: resume put the driver on the diagram (one tap
  // to reopen) even when the draft says exactly which sheet they were in.
  it("resumes straight into the position that was half-entered", async () => {
    const user = newUser();
    stubApi(201, [twoPositions]);
    const { unmount } = renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await user.click(await screen.findByRole("button", { name: /^Position 2,/ }));
    await user.click(screen.getByRole("button", { name: "9" }));
    await waitFor(async () => expect((await loadDraft())?.positions["v1:p2"]?.treads[0]).toBe(9));
    unmount();

    renderFlow();
    const sheet = await screen.findByRole("region", { name: "Position 2" });
    expect(sheet).toBeInTheDocument();
    expect(screen.getByLabelText(/Tread reading 2 of 3/)).toHaveAttribute("aria-current", "true");
  });

  // Spec D5: a review row opens its tyre's sheet on the capture screen.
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

  // CR-3: the review's two boxes are the draft's, so a way into a tyre or
  // back to the vehicle and out again finds them as typed, and Send carries
  // them.
  it("keeps the review's comment and defect report through a tyre opened from its row", async () => {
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

  // The diagram's active mark is the driver's place-keeper. Marking every
  // cell satisfies "the open one is marked" as well as marking one, so the
  // assertion is on the whole set.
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

  // WCAG 2.4.11: the sheet's layer is opaque over the whole screen, so
  // nothing it covers may take focus while a position is open. jsdom and
  // user-event ignore inert, so this pins the attribute; e2e/sheetFit.spec.ts
  // presses Shift+Tab in a browser.
  it("leaves nothing the open sheet covers able to take focus, and frees it on close", async () => {
    const user = newUser();
    stubApi();
    // Stands in for the shell's bar, which CaptureFlow does not render.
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

  // app.inspection.completeness_pct defaults to 100 (NFR-PRO-003), so a
  // submit without it is recorded complete. The denominator is every
  // position on every confirmed unit (FR-INS-065), a rig not the motive
  // unit alone.
  it("counts every unit on the rig in the completeness it reports", async () => {
    const user = newUser();
    const api = stubApi(201, [rigMotive, trailer]);
    renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    // Two positions are still outstanding, so finishing the first opened the
    // next one over the diagram (.cap-sheet-layer covers it). Review is
    // reachable only from the diagram, which is where a driver who stops
    // short of a full rig has to close the sheet to get to.
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    expect(screen.getByText(/1 of 3 positions done/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /submit inspection/i }));
    await screen.findByRole("status");

    const posted = api.mock.calls.find(([, init]) => init?.method === "POST")?.[1];
    const body = JSON.parse(String(posted?.body)) as {
      completeness_pct: number;
      combination_id: string | null;
      observed_member_vehicle_ids: string[];
      readings: unknown[];
    };
    expect(body.readings).toHaveLength(1);
    expect(body.completeness_pct).toBe(33);
    // FR-INS-062/063: the composition the driver confirmed, motive unit
    // included, travels as an observation for a controller to reconcile.
    expect(body.combination_id).toBe("c1");
    expect(body.observed_member_vehicle_ids).toEqual(["v1", "v2"]);
  });

  // TYRE-501 #289 M1: a draft written by a staging build can list its members
  // without its own unit, and must still walk and submit it.
  it.each([
    { served: "the draft's rig", motive: rigMotive },
    { served: "no rig", motive: { ...rigMotive, combination: null } },
  ])(
    "walks and submits the draft's own unit when its list left it out, $served",
    async ({ motive }) => {
      const user = newUser();
      const api = stubApi(201, [motive, trailer]);
      await startDraft({
        driverSubject: DRIVER,
        vehicleId: "v1",
        taskId: null,
        startedAt: "2026-10-22T06:00:00.000Z",
        fleetNumber: "BAC039SP",
        combinationId: "c1",
        observedMemberVehicleIds: ["v2"],
      });
      renderFlow();

      expect(await screen.findByRole("heading", { name: /done$/ })).toHaveTextContent(
        "0 of 3 done",
      );
      expect(screen.getByRole("button", { name: /^Position 1, BAC039SP,/ })).toBeInTheDocument();
      await capturePosition(user);
      await user.click(screen.getByRole("button", { name: /review and submit/i }));
      await user.click(screen.getByRole("button", { name: /submit inspection/i }));
      expect(await screen.findByText("Inspection sent")).toBeInTheDocument();
      // The list sent is the units walked, or the server records a rig
      // without its motive (FR-INS-063).
      const posted = api.mock.calls.find(([, init]) => init?.method === "POST")?.[1];
      const body = JSON.parse(String(posted?.body)) as { observed_member_vehicle_ids: string[] };
      expect(body.observed_member_vehicle_ids).toEqual(["v1", "v2"]);
    },
  );

  // NFR-USE-001a: finishing a position opens the next outstanding one so the
  // driver pays one tap per walk, not one plus a re-orientation. Both rig
  // units carry ids p1/p2 (BR-VEH-003, draft.cellKey), so "next outstanding"
  // must ask by cell.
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

  // Swept at every stage, not once at the end: start and capture unmount
  // before review renders, so a single end-of-test sweep would look like it
  // guarded all four screens while guarding one.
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

    // The entry sheet, reopened. FR-INS-029a's whole risk lives in these
    // labels, and they exist only as aria-labels.
    await user.click(screen.getByRole("button", { name: /^Position 1,/ }));
    expectNothingForbiddenSpoken(container, /tread reading 1 of 3/);
    await user.click(screen.getByRole("button", { name: "Close" }));

    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    expectNothingForbiddenSpoken(container, /submit inspection/);

    await user.click(screen.getByRole("button", { name: /submit inspection/i }));
    await screen.findByRole("status");
    expectNothingForbiddenSpoken(container, /inspection sent/);
  });

  // FR-OFF-014/NFR-USE-005: IndexedDB can throw outright (private window,
  // MDM policy). The driver's Start button can never work, so the alert must
  // sit above the screen switch, not inside one branch.
  it("refuses to start when the device cannot store anything, and names a way out", async () => {
    stubApi(201);
    vi.spyOn(db.drafts, "get").mockRejectedValue(new Error("storage blocked"));
    renderFlow();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/cannot be started/i);
    // The mid-inspection sentence is the one thing this screen must NOT say:
    // there is no inspection to keep open, so it is an instruction that
    // cannot be followed, which NFR-USE-005 rates below saying nothing.
    expect(alert).not.toHaveTextContent(/keep the app open/i);
    expect(screen.getByRole("button", { name: /recheck storage/i })).toBeInTheDocument();
    // The read starts once the draft load has answered (U148), so the
    // button follows the alert.
    expect(await screen.findByRole("button", { name: /start inspection/i })).toBeDisabled();
  });

  // The retry has to re-attempt, not just clear the message. A device policy
  // or a private window is changed by a person, and this is the tap that picks
  // the change up (FR-OFF-013's supported recovery action).
  it("starts working again when storage returns and the driver retries", async () => {
    const user = newUser();
    stubApi(201);
    const blocked = vi.spyOn(db.drafts, "get").mockRejectedValue(new Error("storage blocked"));
    renderFlow();
    await screen.findByRole("alert");

    blocked.mockRestore();
    await user.click(screen.getByRole("button", { name: /recheck storage/i }));

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /start inspection/i })).toBeEnabled(),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // Proves the retry re-attempts rather than clearing the message: the
  // banner stays up through a recheck, so the read count is the proof.
  it("says so again when a retry finds the device still refusing", async () => {
    const user = newUser();
    stubApi(201);
    const blocked = vi.spyOn(db.drafts, "get").mockRejectedValue(new Error("storage blocked"));
    renderFlow();
    expect(await screen.findByRole("button", { name: /start inspection/i })).toBeDisabled();
    expect(blocked).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: /recheck storage/i }));

    await waitFor(() => expect(blocked).toHaveBeenCalledTimes(2));
    // The recheck shows "Loading…" until the read answers, so Start is
    // found again rather than read straight away.
    expect(await screen.findByRole("button", { name: /start inspection/i })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent(/cannot be started/i);
  });

  // The other pre-start route to the same standing refusal: the read
  // succeeded, so nothing warned, and the write is what the device blocks.
  it("refuses to start when the draft itself cannot be written", async () => {
    const user = newUser();
    stubApi(201);
    vi.spyOn(db.drafts, "put").mockRejectedValue(new Error("storage blocked"));
    renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/cannot be started/i);
    expect(screen.getByRole("button", { name: /start inspection/i })).toBeDisabled();
  });

  // The storage alert (hoisted) and the context-fetch failure (inside the
  // switch) can both render at once; asserts the two retry names differ,
  // not just that two buttons exist.
  it("names each retry by what it retries when storage and the context fetch both fail", async () => {
    stubApi(201, []); // nothing served: every GET 404s, so motive.isError becomes true
    vi.spyOn(db.drafts, "get").mockRejectedValue(new Error("storage blocked"));
    renderFlow();

    const reloadVehicle = await screen.findByRole("button", { name: /reload vehicle/i });
    const recheckStorage = await screen.findByRole("button", { name: /recheck storage/i });
    expect(reloadVehicle.textContent).not.toBe(recheckStorage.textContent);
  });

  // The same alert on the other screen that could not show it. A submit that
  // throws re-enables the button and leaves the driver on review, so without
  // this they tap the most important control in the app and observe nothing.
  it("says so on the review screen when the submit cannot be written", async () => {
    const user = newUser();
    stubApi(201);
    renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    await user.click(screen.getByRole("button", { name: /review and submit/i }));

    // Installed only now: the capture above has to reach the draft normally.
    vi.spyOn(db.drafts, "put").mockRejectedValue(new Error("storage blocked"));
    await user.click(screen.getByRole("button", { name: /submit inspection/i }));

    // The mid-inspection wording, not the standing refusal: the readings are
    // on screen and the submit path may still work, so this must not tell the
    // driver the inspection cannot be started.
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/keep the app open/i);
    expect(alert).not.toHaveTextContent(/cannot be started/i);
    expect(screen.queryByRole("button", { name: /recheck storage/i })).toBeNull();
    // Still on review, with the readings on screen and the button live again.
    expect(screen.getByRole("button", { name: /submit inspection/i })).toBeEnabled();
    expect(screen.getByRole("textbox", { name: /anything else wrong/i })).toBeEnabled();
    expect(screen.getByRole("button", { name: /back to the vehicle/i })).toBeEnabled();
  });

  // The defect: a position with treads read and no pressure was banded
  // "Not done" (000023 accepts NULL pressure), hiding FR-INS-036 on a cell
  // the app had every number for.
  it("bands a tread-complete position with no pressure, and counts it done", async () => {
    const user = newUser();
    stubApi(201);
    renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await user.click(await screen.findByRole("button", { name: /^Position 1,/ }));

    // 3mm does not settle the field, another digit still fits under 35mm, so
    // the go key is what moves it on; 4mm does.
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

  // FR-OFF-014: the outbox is not a place work goes to be forgotten. A queued
  // entry that the server has not taken is still the driver's inspection.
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

  // TYRE-146 (Critical): a driver who Starts the wrong truck and captures
  // nothing had no exit. The discard is that exit, and it names what is
  // lost.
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

    // Keep it: nothing moves, the draft is intact.
    await user.click(screen.getByRole("button", { name: "Keep it" }));
    expect((await loadDraft())?.vehicleId).toBe("v1");
    expect(screen.getByRole("heading", { name: /1 of 1 done/ })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /discard this inspection/i }));
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(await screen.findByRole("button", { name: /start inspection/i })).toBeInTheDocument();
    expect(await loadDraft()).toBeUndefined();
  });

  // TYRE-146: a draft whose only observation is "No spare on this unit" had
  // zero captured positions, so the old wording read it as empty right
  // before clearDraft discarded the mark too.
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

  // TYRE-155 end to end on the flow: the spare cell leaves the count, the
  // review reads all done, the payload carries the observation, and the
  // driver paid one tap, the same one they paid to close the sheet before.
  it("reports a unit done when its spare is marked absent, and sends the observation", async () => {
    const user = newUser();
    const api = stubApi(201, [withSpare]);
    const { container } = renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user); // opens the spare next, by the flow's own advance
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

  // CR-4: a mark or a tap that holds no reading leaves the "No spare" mark
  // where the screen shows it, so the observation is sent.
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
      expect((await loadDraft())?.positions["v1:s1"]?.tyreDiffers).toBe(true),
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
  // "No subject, no draft" (U104).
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

  // U104: callback.ts lets a sign-in through when the stamp read fails, so the
  // draft itself must not resume under anyone else. Nothing is discarded,
  // because that is an explicit act (FR-OFF-014).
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
    // A way off the screen for whoever holds the phone.
    expect(screen.getByRole("link", { name: "My inspections" })).toHaveAttribute("href", "/my");
    expect((await loadDraft())?.driverSubject).toBe("oid-other");
  });
});

// TYRE-329, NFR-USE-005: a refusal answers the same on every reload, so it
// says what happened and who can change it, and offers no reload. Only a
// fault that signal can clear keeps the signal line and its button.
describe("a vehicle that does not load", () => {
  // A real Response: the client reads a refusal's body as text (TYRE-389).
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });

  // Every GET fails with this status, or, given a motive, every GET but v1's.
  function answer(status: number, code: string, motive?: CaptureContext) {
    const fetch = vi.fn((url: string) =>
      Promise.resolve(
        motive !== undefined && url.split("?")[0].endsWith("/v1")
          ? json(200, motive)
          : json(status, { code, message: "x" }),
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
    answer(403, code);
    renderFlow();

    expect((await screen.findByRole("alert")).textContent).toBe(sentence);
    expect(screen.queryByRole("button", { name: /reload vehicle/i })).toBeNull();
    expect(screen.queryByText(/Find signal/)).toBeNull();
    expect(screen.getByRole("link", { name: "My inspections" })).toHaveAttribute("href", "/my");
  });

  // The member units load on the start screen, whose own branch comes
  // first, so one that fails is told after Start, beside the saved draft.
  it("says why a rig member's 403 refuses it, not signal", async () => {
    answer(403, "forbidden", rigMotive);
    renderFlow();

    await newUser().click(await screen.findByRole("button", { name: /start inspection/i }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "You do not have permission to inspect a unit on this rig. Ask your fleet office to check you are assigned to it. Your readings are saved.",
    );
    expect(screen.queryByText(/Find signal/)).toBeNull();
    expect(screen.getByRole("link", { name: "My inspections" })).toHaveAttribute("href", "/my");
  });

  it("says to sign in, not to find signal, when a rig member answers 401", async () => {
    answer(401, "unauthorized", rigMotive);
    renderFlow();

    await newUser().click(await screen.findByRole("button", { name: /start inspection/i }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Sign in to load the rest of the rig. Your readings are saved.",
    );
    expect(screen.getByRole("button", { name: "Reload rig" })).toBeInTheDocument();
  });

  // Loading waits only on a copy that is renewing. A member still loading
  // for the first time does not hold the start screen back.
  it("shows the start screen while a rig member first loads", async () => {
    // The member's GET never answers, so it stays on its first load.
    const hang = new Promise<Response>((resolve) => void resolve);
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) =>
        url.split("?")[0].endsWith("/v1") ? Promise.resolve(json(200, rigMotive)) : hang,
      ),
    );
    renderFlow();

    expect(await screen.findByRole("button", { name: /start inspection/i })).toBeInTheDocument();
  });

  // A failed query is fetched again only by a mount, focus or reconnect, so
  // the screen that says try again offers the try.
  it("reloads a rig member that failed with a 500", async () => {
    const user = newUser();
    const fetch = answer(500, "internal", rigMotive);
    renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Could not load the rest of the rig. Find signal and try again. Your readings are saved.",
    );

    fetch.mockImplementation((url: string) =>
      Promise.resolve(json(200, url.split("?")[0].endsWith("/v1") ? rigMotive : trailer)),
    );
    await user.click(screen.getByRole("button", { name: "Reload rig" }));

    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it.each([
    ["a 500", () => answer(500, "internal")],
    [
      "a network fault",
      () => vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch"))),
    ],
  ])("keeps the signal line and the reload for %s", async (_, fail) => {
    fail();
    renderFlow();

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Could not load this vehicle. Find signal and try again.",
    );
    expect(screen.getByRole("button", { name: "Reload vehicle" })).toBeInTheDocument();
  });

  // A 503 auth_unavailable is the token store's latch, which only a page
  // reload clears (apiError.ts), so a Reload that refetches into it is no way
  // out, and signal is not the cause.
  it("says sign-in is unavailable, with a page reload, for a latched store", async () => {
    answer(503, "auth_unavailable");
    renderFlow();

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Sign-in is unavailable right now. Try again shortly.",
    );
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reload vehicle" })).toBeNull();
  });

  it("says the same for a rig member", async () => {
    answer(503, "auth_unavailable", rigMotive);
    renderFlow();

    await newUser().click(await screen.findByRole("button", { name: /start inspection/i }));

    expect((await screen.findByRole("alert")).textContent).toBe(
      "Sign-in is unavailable right now. Try again shortly. Your readings are saved.",
    );
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reload rig" })).toBeNull();
  });
});

const cachedAt = (
  updatedAt: number,
  units: CaptureContext[] = [{ ...context, lastOdometerAgeDays: 1 }],
) => {
  const client = testQueryClient();
  for (const u of units) {
    client.setQueryData(captureContextQuery(u.vehicleId).queryKey, u, { updatedAt });
  }
  return client;
};
const dayAgo = () => Date.now() - 86_400_000;

// A renewal the walk-around must not show (U186): another fleet number, and a
// 20mm removal threshold, which a 13mm tread is at or below.
const renewed: CaptureContext = {
  ...context,
  fleetNumber: "RENEWED",
  config: { ...context.config, removalThresholdMm: 20 },
};

// Waits for a renewal to land in the cache, so an assertion on the screen
// after it cannot pass by racing it.
const landed = (client: QueryClient, id: string, check: (c: CaptureContext) => boolean) =>
  waitFor(() => {
    const cached = client.getQueryData<CaptureContext>(captureContextQuery(id).queryKey);
    expect(cached !== undefined && check(cached)).toBe(true);
  });

const heldOnScreen = () => {
  expect(screen.queryByText("Loading…")).toBeNull();
  expect(screen.getAllByText("BAC039SP")).not.toHaveLength(0);
  expect(screen.queryAllByText(/RENEWED/)).toHaveLength(0);
};

// Answers each unit's GET at once, except the one held open until the test
// answers it, so a screen can be asserted while that renewal is in flight.
function serveOpen(open: string, answered: CaptureContext[] = []) {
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
// Types digits on the open sheet and waits for the field they move it to.
async function typeInto(user: UserEvent, digits: string[], next: string) {
  for (const d of digits) await user.click(screen.getByRole("button", { name: d }));
  await waitFor(() => expect(screen.getByLabelText(next)).toHaveAttribute("aria-current", "true"));
}
const inFlight = (client: QueryClient, id: string) =>
  waitFor(() =>
    expect(client.getQueryState(captureContextQuery(id).queryKey)?.fetchStatus).toBe("fetching"),
  );

// Rule 6: a context read at now counts its days to the tenant's day it was
// fetched on, and a draft's windowed read counts to the tenant day of its
// start, or of now if the start is later (U187). The cache never
// garbage-collects either (gcTime, captureContextQuery).
describe("a vehicle loaded on an earlier day", () => {
  const askedForV1 = (api: ReturnType<typeof stubApi>) =>
    api.mock.calls.some(([url]) => url.split("?")[0].endsWith("/vehicles/v1"));

  it("is loaded again when a capture opens on a later day", async () => {
    const api = stubApi(201, [{ ...context, lastOdometerAgeDays: 2 }]);
    renderWithActor(<CaptureFlow vehicleId="v1" taskId={null} />, {
      client: cachedAt(Date.now() - 86_400_000),
    });

    expect(await screen.findByText("Last reading 412,180 km, 2 days ago")).toBeInTheDocument();
    expect(askedForV1(api)).toBe(true);
  });

  it("is read from the cache on the day it was loaded", async () => {
    const api = stubApi(201, [{ ...context, lastOdometerAgeDays: 2 }]);
    renderWithActor(<CaptureFlow vehicleId="v1" taskId={null} />, {
      client: cachedAt(Date.now()),
    });

    expect(await screen.findByText("Last reading 412,180 km, 1 day ago")).toBeInTheDocument();
    expect(askedForV1(api)).toBe(false);
  });

  // FR-OFF-001: offline it is the only copy there is.
  it("is kept offline", async () => {
    stubApi(201, [{ ...context, lastOdometerAgeDays: 2 }]);
    onlineManager.setOnline(false);
    try {
      renderWithActor(<CaptureFlow vehicleId="v1" taskId={null} />, {
        client: cachedAt(Date.now() - 86_400_000),
      });
      expect(await screen.findByText("Last reading 412,180 km, 1 day ago")).toBeInTheDocument();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  // U179 (TYRE-334): a renewal that fails keeps the copy, so the start
  // screen shows it rather than "Could not load". A phone with bars and no
  // data reads as online.
  it("keeps the earlier day's copy when the renewal fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    renderWithActor(<CaptureFlow vehicleId="v1" taskId={null} />, {
      client: cachedAt(Date.now() - 86_400_000),
    });

    expect(await screen.findByText("Last reading 412,180 km, 1 day ago")).toBeInTheDocument();
    expect(screen.queryByText(/Could not load/)).toBeNull();
  });

  // A resumed draft keys on its own window, seeded from the copy (U148),
  // which nothing may empty while signal is weak.
  it("carries a resumed draft on the copy when the fetch fails", async () => {
    await startDraft({
      driverSubject: DRIVER,
      vehicleId: "v1",
      taskId: null,
      startedAt: new Date(Date.now() - 86_400_000).toISOString(),
    });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    renderWithActor(<CaptureFlow vehicleId="v1" taskId={null} />, {
      client: cachedAt(Date.now() - 86_400_000),
    });

    expect(await screen.findAllByRole("button", { name: /^Position 1,/ })).not.toHaveLength(0);
    expect(screen.queryByText(/Could not load/)).toBeNull();
  });

  // A start screen left open overnight renews on the next focus, which an
  // unlocked phone fires, not only when a capture opens.
  it("is loaded again on focus once the day has turned", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      stubApi(201, [{ ...context, lastOdometerAgeDays: 2 }]);
      renderWithActor(<CaptureFlow vehicleId="v1" taskId={null} />, {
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

  // U186: past Start the walk-around reads the context held at Start. While
  // the renewal is open no Loading covers the sheet, and once it lands the
  // sheet keeps its field and its threshold.
  it("keeps a fresh capture's walk-around through a focus once the day has turned", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const user = newUser();
      stubApi();
      const client = cachedAt(Date.now());
      renderWithActor(<CaptureFlow vehicleId="v1" taskId={null} />, { client });
      await user.click(await screen.findByRole("button", { name: /start inspection/i }));
      await user.click(await screen.findByRole("button", { name: /^Position 1,/ }));
      await user.click(screen.getByRole("button", { name: "1" }));
      const answer = serveOpen("v1");

      vi.setSystemTime(Date.now() + 86_400_000);
      focus();
      await inFlight(client, "v1");
      await typeInto(user, ["3"], "Tread reading 2 of 3");
      expect(screen.queryByText("Loading…")).toBeNull();

      answer(renewed);
      await landed(client, "v1", (c) => c.fleetNumber === "RENEWED");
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

  // The same after a failed start-screen renewal, whose copy stays stale, so
  // a focus past Start renews it.
  it("keeps the walk-around on the copy after a failed start-screen renewal", async () => {
    try {
      const user = newUser();
      const api = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
      vi.stubGlobal("fetch", api);
      const client = cachedAt(dayAgo());
      renderWithActor(<CaptureFlow vehicleId="v1" taskId={null} />, { client });
      const start = await screen.findByRole("button", { name: /start inspection/i });
      expect(reads(api)).toBeGreaterThan(0);
      await user.click(start);
      await user.click(await screen.findByRole("button", { name: /^Position 1,/ }));
      await user.click(screen.getByRole("button", { name: "1" }));
      const answer = serveOpen("v1");

      focus();
      await inFlight(client, "v1");
      await typeInto(user, ["3"], "Tread reading 2 of 3");
      expect(screen.queryByText("Loading…")).toBeNull();

      answer(renewed);
      await landed(client, "v1", (c) => c.fleetNumber === "RENEWED");
      await typeInto(user, ["1", "3"], "Tread reading 3 of 3");
      await typeInto(user, ["1", "4"], "Pressure");

      heldOnScreen();
      expect(screen.getByLabelText("Tread reading 1 of 3")).toHaveTextContent("13");
      expect(screen.queryByText(/replacement point/)).toBeNull();
    } finally {
      focusManager.setFocused(undefined);
    }
  });

  // A renewal with a copy in hand tries once: every retry holds the start
  // screen on Loading, up to 10s each on a phone with bars and no data.
  it("tries a renewal once when a copy is in hand", async () => {
    const api = vi.fn(() => Promise.reject(new TypeError("Failed to fetch")));
    vi.stubGlobal("fetch", api);
    renderWithActor(<CaptureFlow vehicleId="v1" taskId={null} />, {
      client: cachedAt(Date.now() - 86_400_000),
    });

    expect(await screen.findByText("Last reading 412,180 km, 1 day ago")).toBeInTheDocument();
    expect(api).toHaveBeenCalledTimes(1);
  });

  // U182: a draft's window is held once loaded, and a read with nothing
  // loaded tries again when signal returns.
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

    stubApi();
    act(() => {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });

    expect(await screen.findAllByRole("button", { name: /^Position 1,/ })).not.toHaveLength(0);
  });
});

// U186: past Start the walk-around and the review read held contexts. A
// renewal of a held unit that starts or resumes after Start reaches the cache
// only.
describe("the contexts held at Start", () => {
  const mount = (client: QueryClient) =>
    renderWithActor(<CaptureFlow vehicleId="v1" taskId={null} />, { client });

  // The screen leaves Start once the draft is written, so a renewal that
  // lands during that write must not be what the walk-around reads.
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
    stubApi(201, [renewed]);
    await act(() => client.invalidateQueries({ queryKey: ["capture-context"] }));
    await landed(client, "v1", (c) => c.fleetNumber === "RENEWED");
    release();

    await screen.findAllByRole("button", { name: /^Position 1,/ });
    heldOnScreen();
  });

  // FR-OFF-001, U186: offline, the start screen's renewal pauses, and the
  // library resumes it when signal returns, after Start.
  it("keeps the walk-around on its context when a renewal paused before Start lands", async () => {
    const user = newUser();
    stubApi(201, [renewed]);
    const client = cachedAt(dayAgo());
    onlineManager.setOnline(false);
    try {
      mount(client);
      await user.click(await screen.findByRole("button", { name: /start inspection/i }));
      await user.click(await screen.findByRole("button", { name: /^Position 1,/ }));
      await user.click(screen.getByRole("button", { name: "1" }));
      act(() => onlineManager.setOnline(true));
      await landed(client, "v1", (c) => c.fleetNumber === "RENEWED");
      await user.click(screen.getByRole("button", { name: "3" }));

      heldOnScreen();
      expect(screen.getByLabelText("Tread reading 1 of 3")).toHaveTextContent("13");
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it("keeps a rig's trailer on its context when a renewal paused before Start lands", async () => {
    const user = newUser();
    const answer = serveOpen("v2", [rigMotive]);
    const client = cachedAt(dayAgo(), [rigMotive, trailer]);
    onlineManager.setOnline(false);
    try {
      mount(client);
      await user.click(await screen.findByRole("button", { name: /start inspection/i }));
      await screen.findAllByRole("button", { name: /, BAC711TR, / });
      act(() => onlineManager.setOnline(true));
      await inFlight(client, "v2");
      expect(screen.queryByText("Loading…")).toBeNull();
      answer({ ...trailer, fleetNumber: "RENEWED-TR" });
      await landed(client, "v2", (c) => c.fleetNumber === "RENEWED-TR");

      heldOnScreen();
      expect(screen.getAllByText("BAC711TR")).not.toHaveLength(0);
    } finally {
      onlineManager.setOnline(true);
    }
  });

  // The member list is read from the held motive, so a combination changed
  // at the office does not drop a unit from the open walk-around.
  it("keeps every unit on the walk-around when a renewal after Start drops the combination", async () => {
    const user = newUser();
    stubApi(201, [{ ...rigMotive, combination: null }, trailer]);
    const client = cachedAt(dayAgo(), [rigMotive, trailer]);
    onlineManager.setOnline(false);
    try {
      mount(client);
      await user.click(await screen.findByRole("button", { name: /start inspection/i }));
      await screen.findAllByRole("button", { name: /, BAC711TR, / });
      act(() => onlineManager.setOnline(true));
      await landed(client, "v1", (c) => c.combination === null);

      expect(screen.getByRole("heading", { name: "0 of 3 done" })).toBeInTheDocument();
      expect(screen.getAllByRole("button", { name: /, BAC711TR, / })).toHaveLength(2);
    } finally {
      onlineManager.setOnline(true);
    }
  });

  // U179: a member with a copy has not failed, so the reload asks only for
  // the one that has none.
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

  // A client-level call reaches the query whatever its refetch flags say, so
  // the walk-around must not read the query past Start.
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
    stubApi(201, [renewed]);

    await act(() => call(client));
    await landed(client, "v1", (c) => c.fleetNumber === "RENEWED");
    await user.click(screen.getByRole("button", { name: "3" }));

    heldOnScreen();
    expect(screen.getByLabelText("Tread reading 1 of 3")).toHaveTextContent("13");
  });

  // A reset empties the query, so the screen must not wait on its refetch.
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
      expect(client.getQueryState(captureContextQuery("v1").queryKey)?.status).toBe("pending"),
    );
    await user.click(screen.getByRole("button", { name: "3" }));

    heldOnScreen();
    expect(screen.getByLabelText("Tread reading 1 of 3")).toHaveTextContent("13");
  });

  // A reset whose refetch fails leaves the query with no data, which past
  // Start is not a failure to load a held unit.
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
      expect(client.getQueryState(captureContextQuery("v2").queryKey)?.status).toBe("error"),
    );

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getAllByRole("button", { name: /, BAC711TR, / })).toHaveLength(2);
    heldOnScreen();
  });

  // U186 holds to Done. A remount in the same tab resumes through the
  // draft's window, which a renewal of the at-now read after Start does not
  // reach.
  it("resumes a same-tab remount on the contexts held at Start", async () => {
    const user = newUser();
    stubApi(201, [renewed]);
    const client = cachedAt(dayAgo());
    onlineManager.setOnline(false);
    try {
      const first = mount(client);
      await user.click(await screen.findByRole("button", { name: /start inspection/i }));
      await screen.findAllByRole("button", { name: /^Position 1,/ });
      act(() => onlineManager.setOnline(true));
      await landed(client, "v1", (c) => c.fleetNumber === "RENEWED");
      first.unmount();

      mount(client);
      await screen.findAllByRole("button", { name: /^Position 1,/ });
      heldOnScreen();
    } finally {
      onlineManager.setOnline(true);
    }
  });
});

// U186: a cold reload holds no copy, so when the draft's read serves a rig
// other than the one the draft was started on, the walk-around is the list
// the draft was resumed with.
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
  // Each test asserts on the screen Loading gives way to, so a wrong screen
  // fails on what it shows rather than on the test's timeout.
  const settled = () => waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());

  // The office ended the rig with a date before the start, so the read
  // serves no rig.
  it("walks every unit the draft observed when the read serves no rig", async () => {
    await stamped(["v1", "v2"]);
    const api = stubApi(201, [{ ...rigMotive, combination: null }, trailer]);
    renderFlow();

    await settled();
    expect(screen.getByRole("heading", { name: /done$/ })).toHaveTextContent("0 of 3 done");
    expect(screen.getAllByRole("button", { name: /, BAC711TR, / })).toHaveLength(2);
    expect(unitsRead(api)).toEqual(["v1", "v2"]);
  });

  // The rig was replaced before Start while the phone's copy still showed
  // the old one, so the read serves a rig that lacks v2 and adds v3.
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

  // FR-AUT-005: a driver who held v2 only through a rig that ended before
  // the start is refused it over the draft's window.
  it("says a unit of the draft the read refuses is refused", async () => {
    await stamped(["v1", "v2"]);
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) =>
        Promise.resolve(
          url.split("?")[0].endsWith("/v1")
            ? json(200, { ...rigMotive, combination: null })
            : json(403, { code: "forbidden", message: "x" }),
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
  // Passing null for lastStatus would leave the signal wording here.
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
  // U104: a sign-in in another tab can leave another driver's credential
  // here, and sendEntry then refuses the stamp without recording anything.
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

  // TYRE-487 F4: the entry is queued once queueDraft resolves, so a send that fails
  // after it leaves nothing for the driver to retry from Review.
  it("lands on the saved screen, and raises nothing, when the send fails after the queue write", async () => {
    const user = newUser();
    stubApi(201);
    renderFlow();

    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    await capturePosition(user);
    await user.click(screen.getByRole("button", { name: /review and submit/i }));
    // queueDraft only puts, so reading the entry back is what fails.
    vi.spyOn(db.table("outbox"), "get").mockRejectedValue(new Error("blocked"));
    await user.click(screen.getByRole("button", { name: /submit inspection/i }));

    expect(await screen.findByRole("heading", { name: "Inspection saved" })).toBeInTheDocument();
    expect(
      screen.getByText(
        "Your inspection is saved on this phone and will send when the signal returns.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /submit inspection/i })).toBeNull();
    expect(readStorageFaults().degraded).toBe(false);
    expect(await db.table("outbox").count()).toBe(1);
  });

  // TYRE-487 R2: a send that landed before the queue read failed is known
  // once the queue is read again, so the screen says what happened to it,
  // not that it will send.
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
      expect(readStorageFaults().degraded).toBe(false);
      expect(await db.table("outbox").count()).toBe(held);
    },
  );

  // TYRE-501 #278 F2 (U312): the second read can find the entry held for a
  // reason signal cannot clear, and the screen names that hold, as it does
  // without a fault, instead of promising a send.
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
    expect(readStorageFaults().degraded).toBe(false);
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
    expect(readStorageFaults().degraded).toBe(false);
  });
});

const UNAVAILABLE =
  "This phone is not letting the app save anything, so an inspection cannot be started. Private browsing or a work-phone setting usually causes this.";
const DEGRADED =
  "This phone is not saving reliably. Keep the app open until this inspection has been sent.";

// TYRE-339: the faults live above the page, so these drive the real page and
// read the store it reports to.
describe("a storage fault that outlives the page", () => {
  it("clears the degraded warning when the submit's queue write resolves", async () => {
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
    expect(readStorageFaults().degraded).toBe(false);
  });

  // TYRE-448: the draft is gone once the queue write resolves, so a word typed
  // while Send waits on the network must neither reach the draft nor raise
  // the warning over an inspection that was queued.
  it("raises no warning when a box is typed in while Send waits", async () => {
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
    expect(readStorageFaults().degraded).toBe(false);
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
    expect(readStorageFaults().degraded).toBe(false);
  });

  it("clears the degraded warning when the driver discards the inspection", async () => {
    const user = newUser();
    stubApi();
    renderFlow();
    await user.click(await screen.findByRole("button", { name: /start inspection/i }));
    // The capture screen arrives only once Start's draft writes have landed.
    const discard = await screen.findByRole("button", { name: /discard this inspection/i });
    act(() => writeFailed());
    expect(screen.getByText(DEGRADED)).toBeInTheDocument();
    await user.click(discard);
    await user.click(screen.getByRole("button", { name: "Discard" }));

    expect(await screen.findByRole("button", { name: /start inspection/i })).toBeInTheDocument();
    expect(screen.queryByText(DEGRADED)).toBeNull();
  });

  it("clears the degraded warning when the other vehicle's inspection is discarded", async () => {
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
    // The banner shows before the draft read answers, so the held screen is
    // what to wait for.
    await user.click(await screen.findByRole("button", { name: /discard it/i }));
    expect(screen.getByText(DEGRADED)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Discard" }));

    expect(await screen.findByRole("button", { name: /start inspection/i })).toBeInTheDocument();
    expect(screen.queryByText(DEGRADED)).toBeNull();
  });

  it("clears the degraded warning when the draft read finds no draft", async () => {
    stubApi();
    writeFailed();
    renderFlow();
    // The first render is synchronous and the draft read is not, so the
    // banner shows before the read answers.
    expect(screen.getByText(DEGRADED)).toBeInTheDocument();

    await waitFor(() => expect(readStorageFaults().degraded).toBe(false));
    expect(await screen.findByRole("button", { name: /start inspection/i })).toBeEnabled();
    expect(screen.queryByText(DEGRADED)).toBeNull();
  });

  // A navigation unmounts the page; the read on the way back finds the draft.
  it("keeps the degraded warning across a navigation", async () => {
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

  it("shows the blocked banner over a degraded fault, and the degraded one again once a recheck finds the draft", async () => {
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

// TYRE-334, U179: a refresh that fails with a copy in hand keeps the start
// screen and says so; a refusal of the vehicle itself stops it (owner, 19 Nov 2026).
describe("a refresh that fails with a copy in hand", () => {
  // Each unit's GET answered by its own reply, so the motive's and a
  // member's refresh can differ. A unit not listed has no signal.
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
  const mount = (client: QueryClient) =>
    renderWithActor(<CaptureFlow vehicleId="v1" taskId={null} />, { client });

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
    expect(within(notice).getByRole("button", { name: "Reload vehicle" })).toBeInTheDocument();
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
    expect(within(notice).getByRole("link", { name: "My inspections" })).toHaveAttribute(
      "href",
      "/my",
    );
    expect(screen.getByRole("button", { name: /start inspection/i })).toBeEnabled();
  });

  // A superlink, so two members can fail in different ways in one refresh
  // and the order decides nothing (memberNoticeError).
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
      "an earlier member's lost signal, for a latched store",
      offline,
      answer(503, "auth_unavailable"),
      latchedWords,
    ],
  ])("words the member notice over %s", async (_, link1Reply, link2Reply, words) => {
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
  });

  it("words one notice for the vehicle, with the older copy's date, and reloads every unit that failed", async () => {
    const user = newUser();
    const motiveAt = dayAgo();
    const memberAt = motiveAt - 86_400_000;
    const client = testQueryClient();
    client.setQueryData(captureContextQuery("v1").queryKey, rigMotive, { updatedAt: motiveAt });
    client.setQueryData(captureContextQuery("v2").queryKey, trailer, { updatedAt: memberAt });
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
    await user.click(within(notice).getByRole("button", { name: "Reload vehicle" }));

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
      expect(within(notice).getByRole("button", { name: control })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /start inspection/i })).toBeEnabled();
    },
  );
});
// TYRE-319: a scoped actor's capture opens only from an open task of theirs
// on that unit, by the rows of the spec's section 2 table.
const k1: MyTask = {
  id: "k1",
  vehicleId: "v1",
  fleetNumber: "BAC039SP",
  dueAt: "2026-11-21T21:59:59Z",
  state: "OPEN",
  overdue: false,
};
const k2: MyTask = { ...k1, id: "k2", dueAt: "2026-11-22T21:59:59Z" };
// A towed unit's task, captured through the motive.
const k3: MyTask = {
  ...k1,
  id: "k3",
  vehicleId: "v2",
  fleetNumber: "BAC711TR",
  captureVehicleId: "v1",
};
// An unrelated unit's task.
const k9: MyTask = { ...k1, id: "k9", vehicleId: "v9", fleetNumber: "BAC100SP" };
const PICK = "More than one inspection is due on this vehicle. Choose the one to start.";
const HELD_AT = "2026-11-20T06:00:00.000Z";
const NOTHING_DUE =
  "Nothing is due on this vehicle for you. An inspection starts from a task on My inspections.";
const CHOICE = /The task you opened is a different one/;

function renderScoped(linkTaskId: string | null, client = testQueryClient()) {
  return renderWithActor(<CaptureFlow vehicleId="v1" taskId={linkTaskId} />, {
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

// The real route (routes.tsx CaptureRoute), so a forward is seen with the
// remounting the route does.
function renderRouted(at: string, client = testQueryClient()) {
  return renderWithActor(
    <>
      <Routes>
        <Route path="/capture/:vehicleId" element={<CaptureRoute />} />
        <Route path="/my" element={<p>My page</p>} />
      </Routes>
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
  it("row 1: a link to an open task shows Start", async () => {
    stubApi(201, [context], null, [k1]);
    renderScoped("k1");
    await startButton();
  });

  it("row 1, cached: Start shows at once while the list's refetch is still in flight", async () => {
    stubApi(201, [context], null, "pending");
    const client = testQueryClient();
    client.setQueryData(myTasksQuery().queryKey, [k1]);
    renderScoped("k1", client);

    await startButton();
    expect(screen.queryByText("Loading…")).toBeNull();
  });

  it("row 2c: no task of the driver's on this unit shows no form, the words and the way back", async () => {
    stubApi(201, [context], null, [k9]);
    renderScoped(null);

    expect(await screen.findByText(NOTHING_DUE)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "My inspections" })).toHaveAttribute("href", "/my");
    expect(screen.queryByRole("button", { name: /start inspection/i })).toBeNull();
  });

  it("row 2c: a link task not listed, with nothing due on the unit, is nothing due", async () => {
    stubApi(201, [context], null, [k9]);
    renderScoped("k1");

    expect(await screen.findByText(NOTHING_DUE)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /start inspection/i })).toBeNull();
  });

  it("a link with no task waits on a pending read", async () => {
    stubApi(201, [context], null, "pending");
    const client = testQueryClient();
    renderScoped(null, client);

    await landed(client, "v1", () => true);
    // Long enough for a wrongly shown "Nothing is due" to paint, so a gate
    // that skips the wait fails here.
    await expect(screen.findByText(NOTHING_DUE, undefined, { timeout: 500 })).rejects.toThrow();
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /start inspection/i })).toBeNull();
  });

  it("row 2a: one open task shows Start with nothing else to tap, and the submit cites it", async () => {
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

  it("row 2a: a link task that is not usable stands aside for the one open task", async () => {
    const user = newUser();
    stubApi(201, [context], null, [k1]);
    renderScoped("k9");

    await user.click(await startButton());
    await walkAround();
    expect((await loadDraft())?.taskId).toBe("k1");
  });

  it("row 2a: a towed unit's lone task, unticked, blocks Start with that unit's fleet number", async () => {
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

  it("row 2b: several tasks show the pick screen, and a row opens that task's Start", async () => {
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

  // TYRE-501 #289 M4, audit A-B1: Back from the motive's walk-around returns
  // to the trailer's address, and a discarded inspection must not stay on
  // screen under the trailer's name.
  it("A-B1: Back from the motive's walk-around to a trailer's pick, then Discard, shows the trailer's pick", async () => {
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

  it("row 2d: a coupled trailer's address replaces itself with the motive's, naming its task", async () => {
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

  it("row 2d: the same when the link names the trailer's own task", async () => {
    stubApi(201, [rigMotive, trailer], null, [k3]);
    renderRouted("/capture/v2?taskId=k3");

    expect(await screen.findByText("REPLACE /capture/v1?taskId=k3")).toBeInTheDocument();
    await startButton();
  });

  it("Review Focus 4: row 2d forwards when the trailer's own read is refused", async () => {
    stubApi(201, [rigMotive], null, [k3]);
    renderRouted("/capture/v2");

    expect(await screen.findByText("REPLACE /capture/v1?taskId=k3")).toBeInTheDocument();
    await startButton();
  });

  // TYRE-457 R2: the units ticked on the trailer's screen must not decide the
  // motive's walk or its name.
  it("row 2d: a forward after the driver narrowed the rig starts the motive's own, named for it", async () => {
    const user = newUser();
    const client = testQueryClient();
    // A list read before the office coupled the trailer: its task still
    // opens on the trailer, whose context already shows the rig.
    const ownTask: MyTask = { ...k3, id: "k4", captureVehicleId: "v2" };
    const coupled: CaptureContext = { ...trailer, combination: rigMotive.combination };
    stubApi(201, [rigMotive, coupled], null, [ownTask]);
    const branding = { displayName: "Sandbox Fleet", primaryColor: "#E2202A", logoUrl: null };
    renderWithActor(
      <ThemeContext value={{ branding, theme: deriveBrandTheme(branding.primaryColor) }}>
        <RouteTitle page="Inspection">
          <Routes>
            <Route path="/capture/:vehicleId" element={<CaptureRoute />} />
          </Routes>
          <Where />
        </RouteTitle>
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

  it("Review Focus 5: a refetch that leaves one task on the pick screen shows its Start and writes nothing", async () => {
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

  it("row 3: a failed read says so, reloads, and offers the way back", async () => {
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

    await landed(client, "v1", () => true);
    expect(await screen.findByText("Loading…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /start inspection/i })).toBeNull();
  });

  it("row 4: the draft's own task resumes at once, read pending", async () => {
    await holdDraft();
    stubApi(201, [context], null, "pending");
    renderScoped("k1");
    await walkAround();
  });

  it("row 4: a link with no task resumes the draft", async () => {
    await holdDraft();
    stubApi(201, [context], null, "pending");
    renderScoped(null);
    await walkAround();
  });

  it("row 5: a different open task on a unit the draft covers offers the choice", async () => {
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

  it("row 5: a towed unit's task the draft confirmed attached offers the choice", async () => {
    await holdDraft(["v1", "v2"]);
    stubApi(201, [rigMotive, trailer], null, [k3]);
    renderScoped("k3");
    expect(await screen.findByText(CHOICE)).toBeInTheDocument();
  });

  it.each([
    ["a task not open", ["v1"], [k1], "k2"],
    ["a towed unit's task the draft does not cover", ["v1"], [k3], "k3"],
  ])("row 6: %s resumes with the draft's own task", async (_name, observed, tasks, link) => {
    await holdDraft(observed);
    stubApi(201, [context], null, tasks);
    renderScoped(link);

    await walkAround();
    expect(screen.queryByText(CHOICE)).toBeNull();
    expect((await loadDraft())?.taskId).toBe("k1");
  });

  it("row 6: a failed read resumes", async () => {
    await holdDraft();
    stubApi(201, [context], null, "failed");
    renderScoped("k2");
    await walkAround();
    expect((await loadDraft())?.taskId).toBe("k1");
  });

  it("row 6: offline, a read that is paused resumes the draft at once (NFR-AVL-002)", async () => {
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

  it("row 6: a read that has failed once and is retrying resumes the draft", async () => {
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

  it("Review Focus 1: a refetch that lists the link's task after a row 6 resume keeps the walk-around", async () => {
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

describe("the choice screen (TYRE-323, B7)", () => {
  async function holdWithReading() {
    await holdDraft();
    await savePosition({
      positionId: "p1",
      vehicleId: "v1",
      tyreId: "ty1",
      treads: [13, 13, 14],
      pressureKpa: 800,
      pressureTemperature: "UNKNOWN",
      damageFlag: false,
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
    // The walk-around writes the rig's unit summary for Today (TYRE-448).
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

// Every save fails while this runs, and storage works again after it. Start
// writes too, so a test waits for the walk-around before it.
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
    damageFlag: false,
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

  // A second tab, or the installed app beside a browser tab, shares the storage.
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

  // CR-4: a driver who has marked "No spare" in another tab has settled that
  // cell, and a change here that holds no reading does not reopen it.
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
        <Routes>
          <Route path="/capture/:vehicleId" element={<CaptureRoute />} />
        </Routes>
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

  // The phone is slow, not failing: another write has the store, so the saves
  // made here wait behind it.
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
      // Past the hold that finishes a tyre by itself (PRESSURE_HOLD_MS).
      await new Promise((resolve) => setTimeout(resolve, 600));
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
      expect((await loadDraft())?.positions["v1:s1"]?.tyreDiffers).toBe(true),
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

// Two windows on one phone share its storage, and the phone holds one
// inspection at a time (FR-OFF-014).
describe("an inspection sent or discarded in another window (TYRE-543)", () => {
  const ENDED =
    "The inspection you had open here was sent or discarded in another window. Anything you entered after that was not kept.";
  const OTHER = "An inspection for another vehicle is still open on this phone.";

  // The other window ends the inspection on screen and starts one for v9.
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
  // The link's task is the towed unit's, captured through the motive.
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
});

// The owner's answer 2 (TYRE-323): a resumed inspection says when it began,
// on the walk-around and the review, in the fleet's time (rule 6).
describe("the start line on a resumed inspection", () => {
  it("a resumed inspection says when it started, in the fleet's time, on the walk-around and the review", async () => {
    const user = newUser();
    const want = `Started ${formatTenantInstant(HELD_AT, "Asia/Kolkata")}`;
    // The zone is what is tested, so the fleet's time must differ from UTC's.
    expect(want).not.toBe(`Started ${formatTenantInstant(HELD_AT, "UTC")}`);
    await holdDraft();
    stubApi();
    renderWithActor(<CaptureFlow vehicleId="v1" taskId={null} />, {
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

// Spec D4, "The record": the sheet is reopened from the live draft, so what
// a close writes is judged against the entry as it was when the sheet opened,
// and each save carries the warnings of the readings it saves.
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
    ((await loadDraft())?.positions["v1:p1"]?.warnings ?? []).map((w) => [w.code, w.response]);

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
      damageFlag: false,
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
      expect((await loadDraft())?.positions["v1:p1"]?.treads).toEqual([12, 12, 12]),
    );
    expect(await stored()).toEqual([]);
  }, 15000);
});
