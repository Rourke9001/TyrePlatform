import { render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Chrome } from "./Chrome";
import { ActorContext, type ActorState } from "../auth/actorContext";
import { SUBJECT_KEY } from "../api/token";
import { db } from "../capture/draft";
import type { OutboxEntry } from "../capture/outbox";
import type { SubmitPayload } from "../capture/payload";
import { me } from "../test/fixtures";
import { deriveBrandTheme } from "../theme/derive";
import { ThemeContext } from "../theme/themeContext";

const branding = { displayName: "Sandbox Fleet", primaryColor: "#E2202A", logoUrl: null };

function renderShellAt(path: string, capabilities: string[]) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ThemeContext value={{ branding, theme: deriveBrandTheme(branding.primaryColor) }}>
        <ActorContext
          value={{ actor: me({ displayName: "Controller", capabilities }), settled: true }}
        >
          <MemoryRouter initialEntries={[path]}>
            <Chrome>
              <p>screen</p>
            </Chrome>
          </MemoryRouter>
        </ActorContext>
      </ThemeContext>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the shell's main nav", () => {
  it("marks exactly one link current on the deepest nested path", () => {
    renderShellAt("/fleet/tyres/retreads", ["ViewFleet", "ManageAssets", "LogRetread"]);

    const current = screen.getAllByRole("link", { current: "page" });
    expect(current).toHaveLength(1);
    expect(current[0]).toHaveAccessibleName("Retreads");
    expect(screen.getByRole("link", { name: "Units" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Tyres" })).toBeInTheDocument();
  });

  it("offers the dashboard and the exceptions to a fleet viewer", () => {
    renderShellAt("/", ["ViewFleet"]);
    expect(screen.getByRole("link", { name: "Dashboard", current: "page" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Exceptions" })).toHaveAttribute("href", "/exceptions");
  });

  it("renders no navigation at all for an actor holding nothing", () => {
    renderShellAt("/", []);
    expect(screen.getByRole("banner")).toBeInTheDocument();
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.queryByRole("button", { name: "Menu" })).toBeNull();
  });

  it("keeps the dev switchers out of the header", () => {
    renderShellAt("/my", ["CaptureInspection"]);
    const header = screen.getByRole("banner");
    expect(header.querySelector("select")).toBeNull();
    expect(screen.getByText(/^Dev:/)).toBeInTheDocument();
  });
});

const outbox = () => db.table<OutboxEntry, string>("outbox");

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
    lastError: null,
    fleetNumber: null,
    driverSubject: "oid-driver-1",
    legacy: false,
  };
}

function shellTree(client: QueryClient, path: string, state: ActorState) {
  return (
    <QueryClientProvider client={client}>
      <ThemeContext value={{ branding, theme: deriveBrandTheme(branding.primaryColor) }}>
        <ActorContext value={state}>
          <MemoryRouter initialEntries={[path]}>
            <Chrome>
              <p>screen</p>
            </Chrome>
          </MemoryRouter>
        </ActorContext>
      </ThemeContext>
    </QueryClientProvider>
  );
}

const ADMIN = [
  "ViewFleet",
  "CaptureInspection",
  "ManageAssignments",
  "ManageAssets",
  "LogRetread",
  "ViewValuation",
  "ManageConfig",
  "ManageUsers",
];

const WAITING = "1 inspection waiting to send";

describe("the shell for each audience", () => {
  beforeEach(async () => {
    window.localStorage.setItem("tyre.dev.auth", "bearer");
    window.localStorage.setItem(SUBJECT_KEY, "oid-driver-1");
    await db.open();
    await outbox().clear();
    await outbox().put(queued("u-1"));
  });

  afterEach(async () => {
    window.localStorage.clear();
    await outbox().clear();
  });

  it("shows the outbox, sign-in line and dev bar before the actor settles", async () => {
    render(shellTree(new QueryClient(), "/", { actor: null, settled: false }));

    expect(await screen.findByText(WAITING)).toBeVisible();
    const banner = screen.getByRole("banner");
    const regions = screen.getAllByRole("status").filter((s) => !banner.contains(s));
    expect(regions).toHaveLength(2);
    expect(regions[0]).toHaveTextContent(WAITING);
    expect(regions[1]).toBeEmptyDOMElement();
    expect(screen.getByText(/^Dev:/)).toBeInTheDocument();
    expect(within(banner).getByRole("button", { name: "Sign out" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(within(screen.getByRole("main")).getByText("screen")).toBeInTheDocument();
  });

  it("switches to the manager shell once ViewFleet arrives", async () => {
    const client = new QueryClient();
    const { rerender } = render(shellTree(client, "/", { actor: null, settled: false }));
    await screen.findByText(WAITING);
    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();

    const actor = me({ displayName: "Controller", capabilities: ["ViewFleet"] });
    rerender(shellTree(client, "/", { actor, settled: true }));

    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getByRole("link", { name: "Dashboard" })).toBeInTheDocument();
    const line = within(screen.getByRole("banner")).getByText("Controller · Controller");
    expect(line.childNodes).toHaveLength(1);
    expect(await screen.findByText(WAITING)).toBeVisible();
    expect(within(screen.getByRole("main")).getByText("screen")).toBeInTheDocument();
  });

  it("driver actors get the driver shell", async () => {
    const client = new QueryClient();
    const { rerender } = render(shellTree(client, "/my", { actor: null, settled: false }));
    const waiting = await screen.findByText(WAITING);

    const actor = me({
      displayName: "Sandbox Driver",
      role: "DRIVER",
      capabilities: ["CaptureInspection"],
    });
    rerender(shellTree(client, "/my", { actor, settled: true }));

    const line = within(screen.getByRole("banner")).getByText("Sandbox Driver · Driver");
    expect(line.childNodes).toHaveLength(1);
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.queryByRole("button", { name: "Menu" })).toBeNull();
    expect(screen.getByText(WAITING)).toBe(waiting);
    expect(within(screen.getByRole("main")).getByText("screen")).toBeInTheDocument();
  });

  it("gives a driver a link to My inspections from every other page", async () => {
    const client = new QueryClient();
    const driver = me({ role: "DRIVER", capabilities: ["CaptureInspection"] });
    const { rerender } = render(shellTree(client, "/capture/v1", { actor: null, settled: false }));
    await screen.findByText(WAITING);
    expect(screen.queryByRole("navigation")).toBeNull();

    rerender(shellTree(client, "/capture/v1", { actor: driver, settled: true }));
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getAllByRole("link")).toHaveLength(1);
    expect(within(nav).getByRole("link", { name: "My inspections" })).toHaveAttribute(
      "href",
      "/my",
    );

    for (const path of ["/no-such-page", "/MY/"]) {
      rerender(<></>);
      rerender(shellTree(client, path, { actor: driver, settled: true }));
      const links = screen.queryAllByRole("link", { name: "My inspections" });
      expect(links, path).toHaveLength(path === "/no-such-page" ? 1 : 0);
    }
  });

  it("ViewFleet actors get grouped navigation", () => {
    const { unmount } = render(
      shellTree(new QueryClient(), "/", { actor: me({ capabilities: ADMIN }), settled: true }),
    );
    const nav = screen.getByRole("navigation", { name: "Main" });
    const labels = (group: string) =>
      within(within(nav).getByRole("list", { name: group }))
        .getAllByRole("link")
        .map((link) => link.textContent);
    expect(labels("Overview")).toEqual(["Dashboard", "Exceptions"]);
    expect(labels("Fleet")).toEqual(["Units", "Tyres", "Receipts", "Rigs", "Fitments", "Retreads"]);
    expect(labels("Organisation")).toEqual(["Fleet settings", "Add a unit", "Add a user"]);
    expect(within(nav).getByRole("link", { name: "My inspections" })).toHaveAttribute(
      "href",
      "/my",
    );
    expect(within(nav).getAllByRole("link")).toHaveLength(12);
    unmount();

    render(
      shellTree(new QueryClient(), "/", {
        actor: me({ capabilities: ["ViewFleet"] }),
        settled: true,
      }),
    );
    const viewer = screen.getByRole("navigation", { name: "Main" });
    expect(within(viewer).queryByRole("link", { name: "My inspections" })).toBeNull();
    expect(within(viewer).queryByRole("list", { name: "Organisation" })).toBeNull();
    expect(within(viewer).getAllByRole("link")).toHaveLength(5);
  });
});
