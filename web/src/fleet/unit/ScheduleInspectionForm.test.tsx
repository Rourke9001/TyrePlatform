import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

import { ScheduleInspectionForm } from "./ScheduleInspectionForm";
import { ActorContext } from "../../auth/actorContext";
import type { UnitTask } from "../../api/tasks";
import type { Driver, UnitTrip } from "../../api/trips";
import { PageReads } from "../../office/PageReads";
import {
  requestedUrl,
  respond,
  sentBody,
  signedInAs,
  testQueryClient,
  unit,
} from "../../test/fixtures";

const UNIT = unit({ id: "u9", fleetNumber: "TRAILER-9" });

const DRIVERS: Driver[] = [
  { userId: "d1", displayName: "Sandbox Driver", staffNumber: null, onTrip: null },
];

const NO_TRIP: UnitTrip = { trip: null, pulledBy: null };

function task(overrides: Partial<UnitTask> & { id: string }): UnitTask {
  return {
    vehicleId: "u9",
    fleetNumber: "TRAILER-9",
    dueAt: "2026-09-04T22:30:00Z",
    state: "OPEN",
    overdue: false,
    escalated: false,
    responsibleUserId: "d1",
    responsibleDisplayName: "Sandbox Driver",
    responsibleVia: "NOMINATION",
    ...overrides,
  };
}

function stub(opts: { trip?: UnitTrip; drivers?: () => Response; post?: () => Response } = {}) {
  vi.mocked(fetch).mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestedUrl(input);
    if (url === "/api/vehicles/u9/trip") return Promise.resolve(respond(200, opts.trip ?? NO_TRIP));
    if (url === "/api/drivers")
      return Promise.resolve(opts.drivers ? opts.drivers() : respond(200, DRIVERS));
    if (url === "/api/vehicles/u9/inspection-tasks" && init?.method === "POST" && opts.post) {
      return Promise.resolve(opts.post());
    }
    throw new Error(`unstubbed ${url}`);
  });
}

function postIndex(): number {
  return vi
    .mocked(fetch)
    .mock.calls.findIndex(
      (c) => requestedUrl(c[0]) === "/api/vehicles/u9/inspection-tasks" && c[1]?.method === "POST",
    );
}

function renderForm(client = testQueryClient()) {
  return render(
    <ActorContext.Provider value={signedInAs({ capabilities: ["ViewFleet", "ManageAssignments"] })}>
      <QueryClientProvider client={client}>
        <PageReads>
          <ScheduleInspectionForm unit={UNIT} />
        </PageReads>
      </QueryClientProvider>
    </ActorContext.Provider>,
  );
}

describe("scheduling an inspection", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("says who the inspection goes to on a unit a trip covers, and offers no picker", async () => {
    stub({
      trip: {
        pulledBy: { vehicleId: "u1", fleetNumber: "HORSE-1" },
        trip: {
          id: "tr1",
          motive: { vehicleId: "u1", fleetNumber: "HORSE-1" },
          driver: { userId: "d1", displayName: "Melusi" },
          startedAt: "2026-09-01T06:00:00Z",
          startedBy: null,
          endedAt: null,
          trailers: [{ vehicleId: "u9", fleetNumber: "TRAILER-9" }],
        },
      },
    });
    renderForm();

    expect(
      await screen.findByText("This inspection goes to Melusi, on the trip with HORSE-1."),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(/^driver$/i)).toBeNull();
  });

  it("offers the driver picker with Nobody yet first on a unit no trip covers", async () => {
    stub();
    renderForm();

    await screen.findByRole("option", { name: "Sandbox Driver" });
    const options = within(screen.getByLabelText(/^driver$/i))
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(options).toEqual(["Nobody yet", "Sandbox Driver"]);
    expect(screen.queryByText(/assign one before scheduling/i)).toBeNull();
    expect(screen.getByRole("button", { name: "Schedule inspection" })).toBeEnabled();
  });

  it("posts no nomineeUserId and no dueOn when nothing is chosen, and says nobody holds it yet", async () => {
    stub({
      post: () =>
        respond(
          201,
          task({
            id: "t1",
            responsibleUserId: null,
            responsibleDisplayName: null,
            responsibleVia: null,
            escalated: true,
          }),
        ),
    });
    renderForm();
    await screen.findByRole("option", { name: "Sandbox Driver" });
    await userEvent.click(screen.getByRole("button", { name: "Schedule inspection" }));

    const status = await screen.findByRole("status");
    expect(sentBody(postIndex())).toStrictEqual({});
    expect(status).toHaveTextContent(
      "Inspection scheduled, due 05 Sept 2026. No driver holds it yet.",
    );
  });

  it("posts the nominee and dueOn when chosen, confirms through the tenant zone, and resets", async () => {
    stub({ post: () => respond(201, task({ id: "t1", dueAt: "2026-09-04T22:30:00Z" })) });
    renderForm();
    await screen.findByRole("option", { name: "Sandbox Driver" });
    await userEvent.selectOptions(screen.getByLabelText(/^driver$/i), "d1");
    fireEvent.change(screen.getByLabelText(/^due$/i), { target: { value: "2026-09-10" } });
    await userEvent.click(screen.getByRole("button", { name: "Schedule inspection" }));

    const status = await screen.findByRole("status");
    expect(sentBody(postIndex())).toStrictEqual({ nomineeUserId: "d1", dueOn: "2026-09-10" });
    expect(status).toHaveTextContent("Inspection scheduled for Sandbox Driver, due 05 Sept 2026.");
    expect(screen.getByLabelText(/^driver$/i)).toHaveValue("");
    expect(screen.getByLabelText(/^due$/i)).toHaveValue("");
  });

  it("keeps a chosen driver who has left the list, and sends them for the server to refuse", async () => {
    let drivers = DRIVERS;
    stub({
      drivers: () => respond(200, drivers),
      post: () => respond(422, { code: "TY018", message: "Sandbox Driver is no longer active" }),
    });
    const client = testQueryClient();
    renderForm(client);
    await screen.findByRole("option", { name: "Sandbox Driver" });
    await userEvent.selectOptions(screen.getByLabelText(/^driver$/i), "d1");
    drivers = [];
    await act(() => client.invalidateQueries());
    await waitFor(() =>
      expect(screen.getByLabelText(/^driver$/i)).toHaveDisplayValue(
        "Sandbox Driver (no longer listed)",
      ),
    );
    await userEvent.click(screen.getByRole("button", { name: "Schedule inspection" }));
    expect(await screen.findByText("Sandbox Driver is no longer active")).toBeVisible();
    expect(sentBody(postIndex())).toStrictEqual({ nomineeUserId: "d1" });
  });

  it("never prefills the due date", async () => {
    stub();
    renderForm();
    expect(await screen.findByLabelText(/^due$/i)).toHaveValue("");
  });

  it("takes its today from nowhere, not from the browser clock", async () => {
    vi.useFakeTimers({ now: new Date("2027-03-14"), toFake: ["Date"] });
    try {
      stub({ post: () => respond(201, task({ id: "t1" })) });
      renderForm();
      await screen.findByRole("option", { name: "Sandbox Driver" });
      await userEvent.selectOptions(screen.getByLabelText(/^driver$/i), "d1");
      await userEvent.click(screen.getByRole("button", { name: "Schedule inspection" }));

      await screen.findByRole("status");
      expect(sentBody(postIndex())).toStrictEqual({ nomineeUserId: "d1" });
      expect(screen.getByLabelText(/^due$/i)).toHaveValue("");
      expect(document.body.textContent).not.toContain("2027-03-14");
    } finally {
      vi.useRealTimers();
    }
  });

  it("speaks a TY018 refusal in role=alert", async () => {
    stub({
      post: () =>
        respond(422, { code: "TY018", message: "a task is due today or later, never in the past" }),
    });
    renderForm();
    await screen.findByRole("option", { name: "Sandbox Driver" });
    await userEvent.click(screen.getByRole("button", { name: "Schedule inspection" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "a task is due today or later, never in the past",
    );
  });

  it("speaks a TY012 refusal in role=alert", async () => {
    stub({ post: () => respond(422, { code: "TY012", message: "no such user in this fleet" }) });
    renderForm();
    await screen.findByRole("option", { name: "Sandbox Driver" });
    await userEvent.selectOptions(screen.getByLabelText(/^driver$/i), "d1");
    await userEvent.click(screen.getByRole("button", { name: "Schedule inspection" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("no such user in this fleet");
  });

  it("speaks a retry alert when the driver list fails to load", async () => {
    let fail = true;
    stub({
      drivers: () =>
        fail ? respond(500, { code: "boom", message: "down" }) : respond(200, DRIVERS),
    });
    renderForm();

    expect(await screen.findByRole("alert")).toHaveTextContent("We could not load the drivers.");
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByRole("option", { name: "Sandbox Driver" });
  });
});
