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
import { LOADING_ACTOR, me, signedInAs } from "../test/fixtures";
import { deriveBrandTheme } from "../theme/derive";
import { ThemeContext } from "../theme/themeContext";

const branding = { displayName: "Sandbox Fleet", primaryColor: "#E2202A", logoUrl: null };

function renderShellAt(path: string, capabilities: string[]) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ThemeContext value={{ branding, theme: deriveBrandTheme(branding.primaryColor) }}>
        <ActorContext value={signedInAs({ displayName: "Controller", capabilities })}>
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

const SANDBOX_DRIVER = me({
  displayName: "Sandbox Driver",
  role: "DRIVER",
  capabilities: ["CaptureInspection"],
});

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
    await outbox().clear();
  });

  it("shows the outbox, sign-in line and dev bar before the actor settles", async () => {
    render(shellTree(new QueryClient(), "/", LOADING_ACTOR));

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
    const { rerender } = render(shellTree(client, "/", LOADING_ACTOR));
    await screen.findByText(WAITING);
    expect(screen.queryByRole("navigation", { name: "Main" })).toBeNull();

    const actor = me({ displayName: "Controller", capabilities: ["ViewFleet"] });
    rerender(shellTree(client, "/", signedInAs(actor)));

    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getByRole("link", { name: "Dashboard" })).toBeInTheDocument();
    const line = within(screen.getByRole("banner")).getByText("Controller · Controller");
    expect(line.childNodes).toHaveLength(1);
    expect(await screen.findByText(WAITING)).toBeVisible();
    expect(within(screen.getByRole("main")).getByText("screen")).toBeInTheDocument();
  });

  it("driver actors get the driver shell", async () => {
    render(shellTree(new QueryClient(), "/my", signedInAs(SANDBOX_DRIVER)));

    const line = within(screen.getByRole("banner")).getByText("Sandbox Driver · Driver");
    expect(line.childNodes).toHaveLength(1);
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.queryByRole("button", { name: "Menu" })).toBeNull();
    expect(await screen.findByText(WAITING)).toBeVisible();
    expect(within(screen.getByRole("main")).getByText("screen")).toBeInTheDocument();
  });

  it("keeps the page and the outbox line mounted when the driver's sign-in arrives", async () => {
    const client = new QueryClient();
    const { rerender } = render(shellTree(client, "/my", LOADING_ACTOR));
    const waiting = await screen.findByText(WAITING);
    const page = screen.getByText("screen");

    rerender(shellTree(client, "/my", signedInAs(SANDBOX_DRIVER)));

    expect(screen.getByText("Sandbox Driver · Driver")).toBeInTheDocument();
    expect(screen.getByText(WAITING)).toBe(waiting);
    expect(screen.getByText("screen")).toBe(page);
  });

  it("gives a driver on a capture page one link, to My inspections, once the sign-in arrives", async () => {
    const client = new QueryClient();
    const { rerender } = render(shellTree(client, "/capture/v1", LOADING_ACTOR));
    await screen.findByText(WAITING);
    expect(screen.queryByRole("navigation")).toBeNull();

    rerender(shellTree(client, "/capture/v1", signedInAs(SANDBOX_DRIVER)));
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).getAllByRole("link")).toHaveLength(1);
    expect(within(nav).getByRole("link", { name: "My inspections" })).toHaveAttribute(
      "href",
      "/my",
    );
  });

  it.each([
    { path: "/no-such-page", what: "links to My inspections from an unknown address", links: 1 },
    { path: "/MY/", what: "takes /MY/ for My inspections itself, with no link to it", links: 0 },
  ])("$what", ({ path, links }) => {
    render(shellTree(new QueryClient(), path, signedInAs(SANDBOX_DRIVER)));
    expect(screen.queryAllByRole("link", { name: "My inspections" })).toHaveLength(links);
  });

  it("ViewFleet actors get grouped navigation", () => {
    const { unmount } = render(
      shellTree(new QueryClient(), "/", signedInAs({ capabilities: ADMIN })),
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

    render(shellTree(new QueryClient(), "/", signedInAs({ capabilities: ["ViewFleet"] })));
    const viewer = screen.getByRole("navigation", { name: "Main" });
    expect(within(viewer).queryByRole("link", { name: "My inspections" })).toBeNull();
    expect(within(viewer).queryByRole("list", { name: "Organisation" })).toBeNull();
    expect(within(viewer).getAllByRole("link")).toHaveLength(5);
  });
});
