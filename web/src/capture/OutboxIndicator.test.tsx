import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ActorContext } from "../auth/actorContext";
import { savePosition } from "../test/draftStore";
import { heldInspection, heldPhoto, signedInAs, signInFailed } from "../test/fixtures";
import { expectNothingForbiddenSpoken } from "../test/spoken";
import { cellKey, clearDraft, db, startDraft } from "./draft";
import type { OutboxEntry } from "./outbox";
import * as outboxModule from "./outbox";
import * as photoModule from "./photoQueue";
import { CLOCK_AHEAD_COPY, NOT_ON_TASK_COPY, queueDraft } from "./outbox";
import { OutboxIndicator } from "./OutboxIndicator";

const THIS_DRIVER = "oid-driver-1";

const outbox = () => db.table<OutboxEntry, string>("outbox");
const photos = () => db.table("photos");

vi.mock("../auth/oidc", () => ({
  signIn: vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
}));

beforeEach(async () => {
  await db.open();
  await outbox().clear();
  await photos().clear();
  await clearDraft();
  window.localStorage.setItem("tyre.dev.user-id", THIS_DRIVER);
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await outbox().clear();
  await photos().clear();
  await clearDraft();
});

async function renderAndReadQueues() {
  const inspections = vi.spyOn(outboxModule, "listOutbox");
  const summary = vi.spyOn(photoModule, "photoSummary");
  const view = render(<OutboxIndicator />);
  await waitFor(() => {
    expect(inspections).toHaveBeenCalled();
    expect(summary).toHaveBeenCalled();
  });
  await act(async () => {
    await Promise.all(
      [...inspections.mock.results, ...summary.mock.results].map(
        (r) => r.value as Promise<unknown>,
      ),
    );
  });
  return view;
}

describe("OutboxIndicator", () => {
  it("renders nothing while the queue is empty", async () => {
    const { container } = await renderAndReadQueues();
    expect(container).toBeEmptyDOMElement();
  });

  it("counts an inspection queued after it mounted", async () => {
    render(<OutboxIndicator />);
    expect(screen.queryByRole("status")).toBeNull();

    await outbox().put(heldInspection("u1"));

    expect(await screen.findByText(/1 inspection waiting to send/i)).toBeInTheDocument();
  });

  it("is a region a screen reader can find by name", async () => {
    await outbox().put(heldInspection("u1"));
    render(<OutboxIndicator />);

    expect(await screen.findByRole("region", { name: "Saved on this phone" })).toHaveTextContent(
      "1 inspection waiting to send",
    );
  });

  it("drops the count again when the queue drains", async () => {
    await outbox().put(heldInspection("u1"));
    const { container } = render(<OutboxIndicator />);
    await screen.findByText(/1 inspection waiting to send/i);

    await outbox().delete("u1");

    await vi.waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it("says 1 inspection needs and 2 inspections need the office", async () => {
    await outbox().put(heldInspection("u1", { state: "failed" }));
    render(<OutboxIndicator />);
    expect(await screen.findByText(/^1 inspection needs the office$/)).toBeInTheDocument();

    await outbox().put(heldInspection("u2", { state: "failed" }));
    expect(await screen.findByText(/^2 inspections need the office$/)).toBeInTheDocument();
  });

  it("separates what is waiting from what needs a person", async () => {
    await outbox().put(heldInspection("u1"));
    await outbox().put(heldInspection("u2", { state: "failed" }));
    render(<OutboxIndicator />);

    expect(await screen.findByText(/1 inspection waiting to send/i)).toBeInTheDocument();
    expect(screen.getByText(/1 inspection needs the office/i)).toBeInTheDocument();
  });

  it("says so when an inspection has been waiting over two days", async () => {
    await outbox().put(heldInspection("u1", { queuedAt: Date.now() - 49 * 3_600_000 }));
    render(<OutboxIndicator />);

    expect(await screen.findByText(/waiting over two days/i)).toBeInTheDocument();
  });

  it.each([
    [403, "tenant_inactive", "This company's account is not active. Contact your fleet office."],
    [403, "not_provisioned", "Ask your fleet office to set up your account."],
    [503, "auth_unavailable", "Sign-in is unavailable right now. Try again shortly."],
    [500, null, "The server could not take it yet. It will send by itself."],
  ] as const)("names what holds a %i %s entry after two days", async (status, code, sentence) => {
    await outbox().put(
      heldInspection("u1", {
        queuedAt: Date.now() - 49 * 3_600_000,
        lastStatus: status,
        lastCode: code,
      }),
    );
    render(<OutboxIndicator />);

    expect(await screen.findByText(`Waiting over two days. ${sentence}`)).toBeInTheDocument();
    expect(screen.queryByText(/find signal/i)).toBeNull();
  });

  it("prefixes the clock line for a stale TY021 entry, once", async () => {
    await outbox().put(
      heldInspection("u1", {
        queuedAt: Date.now() - 49 * 3_600_000,
        lastStatus: 422,
        lastCode: "TY021",
      }),
    );
    render(<OutboxIndicator />);

    expect(
      await screen.findByText(`Waiting over two days. ${CLOCK_AHEAD_COPY}`),
    ).toBeInTheDocument();
    expect(screen.getAllByText(/clock is ahead/)).toHaveLength(1);
  });

  it("lets the driver hand a refused inspection to the office and drop it", async () => {
    const user = userEvent.setup();
    await outbox().put(heldInspection("u-failed", { state: "failed" }));
    const { container } = render(<OutboxIndicator />);

    await screen.findByText(/needs the office/);
    expectNothingForbiddenSpoken(container, /office/i);
    await user.click(screen.getByRole("button", { name: /the office has this one/i }));
    expect(screen.getByRole("group", { name: /remove this inspection/i })).toHaveTextContent(
      /the office must already have/i,
    );
    expectNothingForbiddenSpoken(container, /office/i);
    await user.click(screen.getByRole("button", { name: "Remove" }));

    await waitFor(async () => expect(await outbox().count()).toBe(0));
  });

  it("offers no removal for an inspection still waiting to send", async () => {
    await outbox().put(heldInspection("u-queued"));
    render(<OutboxIndicator />);
    await screen.findByText(/waiting to send/);
    expect(screen.queryByRole("button", { name: /the office has this one/i })).toBeNull();
  });

  it("tells the driver the phone clock is ahead when that is why it has not sent", async () => {
    await outbox().put(heldInspection("u-skew", { lastCode: "TY021", attempts: 1 }));
    const { container } = render(<OutboxIndicator />);
    const line = await screen.findByText(/clock is ahead/i);
    expect(line).toHaveTextContent(/check the time/i);
    expectNothingForbiddenSpoken(container, /clock is ahead/i);
  });

  it("names the vehicle so two failed entries can be told apart", async () => {
    const user = userEvent.setup();
    await outbox().put(heldInspection("u-101", { state: "failed", fleetNumber: "BAC 101" }));
    await outbox().put(heldInspection("u-202", { state: "failed", fleetNumber: "BAC 202" }));
    const { container } = render(<OutboxIndicator />);

    await screen.findByRole("button", { name: /the office has bac 101/i });
    screen.getByRole("button", { name: /the office has bac 202/i });
    expectNothingForbiddenSpoken(container, /bac 101/i);

    await user.click(screen.getByRole("button", { name: /the office has bac 101/i }));
    await user.click(screen.getByRole("button", { name: "Remove" }));

    await waitFor(async () => expect(await outbox().count()).toBe(1));
    const [remaining] = await outbox().toArray();
    expect(remaining.clientUuid).toBe("u-202");
    expect(screen.getByRole("button", { name: /the office has bac 202/i })).toBeInTheDocument();
    expect(screen.queryByText("Could not remove it. Try again.")).toBeNull();
  });

  it("says an entry was refused for citing no task, beside that vehicle only", async () => {
    await outbox().put(
      heldInspection("u-029", {
        state: "failed",
        fleetNumber: "BAC 029",
        lastStatus: 422,
        lastCode: "TY029",
      }),
    );
    await outbox().put(
      heldInspection("u-003", {
        state: "failed",
        fleetNumber: "BAC 003",
        lastStatus: 409,
        lastCode: "TY003",
      }),
    );
    render(<OutboxIndicator />);

    const office = await screen.findByRole("button", { name: /the office has bac 029/i });
    const line = office.closest("div");
    expect(line).toHaveTextContent(NOT_ON_TASK_COPY);
    expect(screen.getAllByText(NOT_ON_TASK_COPY)).toHaveLength(1);
    expect(
      screen.getByRole("button", { name: /the office has bac 003/i }).closest("div"),
    ).not.toHaveTextContent(NOT_ON_TASK_COPY);
  });

  it("says so on the entry's line when the phone refuses to remove it", async () => {
    const user = userEvent.setup();
    await outbox().put(heldInspection("u-101", { state: "failed", fleetNumber: "BAC 101" }));
    await outbox().put(heldInspection("u-202", { state: "failed", fleetNumber: "BAC 202" }));
    const refused = vi.spyOn(outbox(), "delete").mockRejectedValueOnce(new Error("blocked"));
    try {
      render(<OutboxIndicator />);
      await user.click(await screen.findByRole("button", { name: "The office has BAC 101" }));
      await user.click(screen.getByRole("button", { name: "Remove" }));

      const line = await screen.findByText("Could not remove it. Try again.");
      expect(screen.getAllByText("Could not remove it. Try again.")).toHaveLength(1);
      const group = screen.getByRole("group", { name: /remove this inspection/i });
      expect(group.parentElement).toContainElement(line);
      expect(await outbox().count()).toBe(2);

      await user.click(screen.getByRole("button", { name: "Remove" }));
      await waitFor(async () => expect(await outbox().count()).toBe(1));
      expect(screen.queryByText("Could not remove it. Try again.")).toBeNull();
      expect(screen.getByRole("button", { name: "The office has BAC 202" })).toBeInTheDocument();
    } finally {
      refused.mockRestore();
    }
  });

  it("stale and failed lines and Sync now are visible", async () => {
    window.localStorage.setItem("tyre.dev.auth", "bearer");
    window.localStorage.setItem("tyre.auth.subject", THIS_DRIVER);
    try {
      await outbox().put(heldInspection("u-stale", { queuedAt: Date.now() - 49 * 3_600_000 }));
      await outbox().put(heldInspection("u-held", { lastStatus: 401 }));
      await outbox().put(heldInspection("u-failed", { state: "failed", fleetNumber: "SBX 101" }));
      render(<OutboxIndicator />);

      const shown = [
        await screen.findByText("Waiting over two days. Please find signal and sync."),
        screen.getByText("2 inspections waiting to send"),
        screen.getByText("1 inspection needs the office"),
        screen.getByRole("button", { name: "The office has SBX 101" }),
        screen.getByText("Sign in to send 1 inspection"),
        screen.getByRole("button", { name: "Sign in" }),
        screen.getByRole("button", { name: "Sync now" }),
      ];
      for (const element of shown) {
        expect(element).toBeVisible();
        expect(element.closest("details:not([open])")).toBeNull();
      }
    } finally {
      window.localStorage.clear();
    }
  });

  it("sends an inspection that is still backing off when Sync now is tapped", async () => {
    window.localStorage.setItem("tyre.dev.user-id", THIS_DRIVER);
    try {
      vi.mocked(fetch).mockResolvedValue(
        new Response(JSON.stringify({ inspectionId: "i-1" }), { status: 201 }),
      );
      await outbox().put(heldInspection("u-backoff"));
      render(<OutboxIndicator />);
      await screen.findByText("1 inspection waiting to send");
      expect(fetch).not.toHaveBeenCalled();

      await userEvent.setup().click(screen.getByRole("button", { name: "Sync now" }));

      await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
      expect(vi.mocked(fetch).mock.calls[0][0]).toBe("/api/inspections");
    } finally {
      window.localStorage.clear();
    }
  });
});

describe("the sign-in line", () => {
  beforeEach(() => {
    window.localStorage.setItem("tyre.dev.auth", "bearer");
    window.localStorage.setItem("tyre.auth.subject", THIS_DRIVER);
  });
  it("prefixes the sign-in line for this driver's stale entry, once", async () => {
    await outbox().put(
      heldInspection("u1", { queuedAt: Date.now() - 49 * 3_600_000, lastStatus: 401 }),
    );
    render(<OutboxIndicator />);

    expect(
      await screen.findByText("Waiting over two days. Sign in to send 1 inspection"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Sign in to send it/)).toBeNull();
  });

  it("asks for the capturing driver's sign-in on another driver's stale entry", async () => {
    window.localStorage.setItem("tyre.auth.subject", "oid-driver-2");
    await outbox().put(
      heldInspection("u1", { queuedAt: Date.now() - 49 * 3_600_000, lastStatus: 401 }),
    );
    render(<OutboxIndicator />);

    expect(
      await screen.findByText(
        "Waiting over two days. The driver who captured it needs to sign in here to send it.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Sign in to send/)).toBeNull();
  });

  it.each([
    [null, null],
    [503, null],
    [422, "TY021"],
    [403, "tenant_inactive"],
  ] as const)(
    "asks for the capturing driver's sign-in on another driver's stale entry held by %s %s",
    async (status, code) => {
      window.localStorage.setItem("tyre.auth.subject", "oid-driver-2");
      await outbox().put(
        heldInspection("u1", {
          queuedAt: Date.now() - 49 * 3_600_000,
          lastStatus: status,
          lastCode: code,
        }),
      );
      render(<OutboxIndicator />);

      await screen.findByText("1 inspection waiting to send");
      expect(screen.getAllByText(/Waiting over two days/).map((line) => line.textContent)).toEqual([
        "Waiting over two days. The driver who captured it needs to sign in here to send it.",
      ]);
      expect(screen.queryByText(/clock is ahead/)).toBeNull();
    },
  );

  it.each([[401], [null]])(
    "names no other driver for a stale %s entry while nobody is signed in",
    async (status) => {
      window.localStorage.removeItem("tyre.auth.subject");
      await outbox().put(
        heldInspection("u1", { queuedAt: Date.now() - 49 * 3_600_000, lastStatus: status }),
      );
      render(
        <ActorContext.Provider value={signInFailed("signed-out")}>
          <OutboxIndicator />
        </ActorContext.Provider>,
      );

      await screen.findByText("1 inspection waiting to send");
      expect(screen.getAllByText(/Waiting over two days/).map((line) => line.textContent)).toEqual([
        "Waiting over two days. The driver who captured it needs to sign in here to send it.",
      ]);
      expect(screen.queryByText(/Another driver/)).toBeNull();
    },
  );

  it("leaves another driver's TY021 entry off the clock line", async () => {
    window.localStorage.setItem("tyre.auth.subject", "oid-driver-2");
    await outbox().put(heldInspection("u1", { lastStatus: 422, lastCode: "TY021" }));
    render(<OutboxIndicator />);

    await screen.findByText("1 inspection waiting to send");
    expect(screen.queryByText(/clock is ahead/)).toBeNull();
  });

  it("warns with an alert when this driver's stale entry waits on a sign-in", async () => {
    await outbox().put(
      heldInspection("u1", { queuedAt: Date.now() - 49 * 3_600_000, lastStatus: 401 }),
    );
    render(<OutboxIndicator />);

    const line = await screen.findByText("Waiting over two days. Sign in to send 1 inspection");
    expect(line).toHaveAttribute("role", "alert");
    expect(line).toHaveClass("cap-outbox-line--stop");
  });

  it("asks this driver to sign in to send what a 401 is holding", async () => {
    await outbox().put(heldInspection("u1", { lastStatus: 401 }));
    render(<OutboxIndicator />);
    expect(await screen.findByText("Sign in to send 1 inspection")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
  });

  it("keeps the sign-in action and its failure line outside the band's live region", async () => {
    await outbox().put(heldInspection("u1", { lastStatus: 401 }));
    render(<OutboxIndicator />);
    await screen.findByText("Sign in to send 1 inspection");
    const button = screen.getByRole("button", { name: "Sign in" });
    await userEvent.setup().click(button);
    const failure = await screen.findByText("Could not start sign-in. Find signal and try again.");

    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Sign in to send 1 inspection");
    expect(status).not.toContainElement(button);
    expect(status).not.toContainElement(failure);
  });

  it("keeps both Remove questions and their failure lines outside the band's live region", async () => {
    const user = userEvent.setup();
    await outbox().put(heldInspection("u1", { state: "failed", fleetNumber: "BAC 101" }));
    await photos().put(heldPhoto({ state: "failed", fleetNumber: "T1", nextAttemptAt: 0 }));
    const inspectionKept = vi.spyOn(outbox(), "delete").mockRejectedValueOnce(new Error("blocked"));
    render(<OutboxIndicator />);
    const status = await screen.findByRole("status");
    try {
      await user.click(await screen.findByRole("button", { name: "The office has BAC 101" }));
      const question = screen.getByRole("group", { name: /remove this inspection/i });
      expect(status).not.toContainElement(question);
      await user.click(screen.getByRole("button", { name: "Remove" }));
      const line = await screen.findByText("Could not remove it. Try again.");
      expect(line).toHaveAttribute("role", "alert");
      expect(status).not.toContainElement(line);
      await user.click(screen.getByRole("button", { name: "Keep it" }));
    } finally {
      inspectionKept.mockRestore();
    }

    const photoKept = vi.spyOn(photos(), "delete").mockRejectedValueOnce(new Error("blocked"));
    try {
      await user.click(await screen.findByRole("button", { name: "Remove the photo of T1" }));
      const question = screen.getByRole("group", { name: /remove this photo/i });
      expect(status).not.toContainElement(question);
      await user.click(screen.getByRole("button", { name: "Remove" }));
      const line = await screen.findByText("Could not remove it. Try again.");
      expect(line).toHaveAttribute("role", "alert");
      expect(status).not.toContainElement(line);
    } finally {
      photoKept.mockRestore();
    }
    expect(status).toHaveTextContent("1 inspection needs the office");
    expect(status).toHaveTextContent("1 photo could not be sent");
  });

  it("says last what only the driver can clear, next to the buttons that clear it", async () => {
    await outbox().bulkPut([
      heldInspection("u1", { lastCode: "TY021" }),
      heldInspection("u2", { state: "failed", lastStatus: 422 }),
    ]);
    await photos().put(heldPhoto({ state: "failed" }));
    render(<OutboxIndicator />);
    await screen.findByText("1 photo could not be sent");
    expect(screen.getByRole("status").textContent).toMatch(
      /clock is ahead.*1 inspection needs the office1 photo could not be sent$/,
    );
  });

  it("asks this driver to sign in to send a photograph a 401 is holding", async () => {
    await photos().put(heldPhoto({ state: "queued", lastStatus: 401 }));
    render(<OutboxIndicator />);
    expect(await screen.findByText("1 photo waiting to send")).toBeInTheDocument();
    expect(screen.getByText("Sign in to send 1 photo")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeInTheDocument();
  });

  it("names inspections and photographs in one sign-in line", async () => {
    await outbox().put(heldInspection("u1", { lastStatus: 401 }));
    await photos().bulkPut([
      heldPhoto({ state: "queued", lastStatus: 401 }),
      heldPhoto({ state: "sending", lastStatus: 401 }),
    ]);
    render(<OutboxIndicator />);
    expect(
      await screen.findByText("Sign in to send 1 inspection and 2 photos"),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Sign in" })).toHaveLength(1);
  });

  it("counts only the photographs this driver may send that a 401 holds", async () => {
    await photos().bulkPut([
      heldPhoto({ state: "queued", lastStatus: 401, driverSubject: "oid-other" }),
      heldPhoto({ state: "queued", lastStatus: 401, driverSubject: null, legacy: true }),
      heldPhoto({ state: "queued", lastStatus: 503 }),
      heldPhoto({ state: "queued", lastStatus: null }),
    ]);
    render(<OutboxIndicator />);
    await screen.findByText("4 photos waiting to send");
    expect(screen.getByText("Sign in to send 1 photo")).toBeInTheDocument();
  });

  it("counts only this driver's held work", async () => {
    await outbox().put(heldInspection("u1", { lastStatus: 401 }));
    await outbox().put(heldInspection("u2", { lastStatus: 401, driverSubject: "oid-other" }));
    render(<OutboxIndicator />);
    await screen.findByText(/2 inspections waiting to send/);
    expect(screen.getByText("Sign in to send 1 inspection")).toBeInTheDocument();
  });

  it.each(["signed-out", "not-set-up", "tenant-inactive", "unavailable"] as const)(
    "stays quiet while the %s gate screen is showing",
    async (failure) => {
      await outbox().put(heldInspection("u1", { lastStatus: 401 }));
      render(
        <ActorContext.Provider value={signInFailed(failure)}>
          <OutboxIndicator />
        </ActorContext.Provider>,
      );
      await screen.findByText(/1 inspection waiting to send/);
      expect(screen.queryByText(/Sign in to send/)).toBeNull();
      expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
    },
  );

  it("still offers the sign-in when the page has an actor and a later 401 holds work", async () => {
    await outbox().put(heldInspection("u1", { lastStatus: 401 }));
    render(
      <ActorContext.Provider value={signedInAs()}>
        <OutboxIndicator />
      </ActorContext.Provider>,
    );
    expect(await screen.findByText("Sign in to send 1 inspection")).toBeInTheDocument();
  });
});

describe("a queue the phone cannot read", () => {
  const UNREADABLE = "This phone's saved inspections cannot be read.";

  it.each([
    ["the inspections", outbox],
    ["the photographs", photos],
  ])("says so when %s cannot be read", async (_, table) => {
    const read = vi.spyOn(table(), "toArray").mockRejectedValue(new Error("blocked"));
    const index = vi.spyOn(table(), "where").mockImplementation(() => {
      throw new Error("blocked");
    });
    try {
      render(<OutboxIndicator />);
      expect(await screen.findByText(UNREADABLE)).toHaveAttribute("role", "alert");
    } finally {
      read.mockRestore();
      index.mockRestore();
    }
  });

  it("says so when the phone will not open its storage at all", async () => {
    db.close();
    try {
      render(<OutboxIndicator />);
      expect(await screen.findByText(UNREADABLE)).toBeInTheDocument();
    } finally {
      await db.open();
    }
  });

  it("reads again by itself, and the words go once the queue can be read", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const read = vi.spyOn(outbox(), "toArray").mockRejectedValue(new Error("blocked"));
    try {
      const { container } = render(<OutboxIndicator />);
      await screen.findByText(UNREADABLE);
      read.mockRestore();
      await vi.advanceTimersByTimeAsync(5_000);
      await waitFor(() => expect(container).toBeEmptyDOMElement());
    } finally {
      read.mockRestore();
      vi.useRealTimers();
    }
  });
});

describe("photographs in the band", () => {
  it("counts a photograph waiting with no inspection beside it, and Sync now sends it", async () => {
    await photos().put(heldPhoto({ state: "queued" }));
    render(<OutboxIndicator />);
    expect(await screen.findByText("1 photo waiting to send")).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();

    await userEvent.setup().click(screen.getByRole("button", { name: "Sync now" }));

    await waitFor(() =>
      expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === "PUT")).toBe(true),
    );
  });

  it("counts photographs in words beside the inspections", async () => {
    await outbox().put(heldInspection("u-q"));
    await photos().bulkPut([
      heldPhoto({ inspectionClientUuid: "u-q" }),
      heldPhoto({ state: "sending", inspectionClientUuid: "other" }),
    ]);
    render(<OutboxIndicator />);
    expect(await screen.findByText("2 photos waiting to send")).toBeInTheDocument();
    expect(screen.getByText("1 inspection waiting to send")).toBeInTheDocument();
  });

  it("names a photograph that could not be sent and removes it on confirmation", async () => {
    const user = userEvent.setup();
    const row = heldPhoto({ state: "failed", fleetNumber: "T1", nextAttemptAt: 0 });
    await photos().put(row);
    render(<OutboxIndicator />);

    expect(await screen.findByText("1 photo could not be sent")).toHaveAttribute("role", "alert");
    await user.click(screen.getByRole("button", { name: "Remove the photo of T1" }));
    expect(
      screen.getByRole("group", { name: /remove this photo from the phone/i }),
    ).toHaveTextContent("It will not be sent to the office.");
    await user.click(screen.getByRole("button", { name: "Remove" }));

    await waitFor(async () => expect(await photos().count()).toBe(0));
  });

  it("calls a photograph with no fleet number this photo", async () => {
    await photos().put(heldPhoto({ state: "failed", nextAttemptAt: 0 }));
    render(<OutboxIndicator />);
    expect(await screen.findByRole("button", { name: "Remove this photo" })).toBeInTheDocument();
  });

  it("renders no line for a draft's photograph, and counts it once the draft is queued", async () => {
    const draft = await startDraft({
      driverSubject: THIS_DRIVER,
      vehicleId: "v1",
      taskId: null,
      startedAt: "2026-12-07T06:00:00Z",
    });
    await savePosition({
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
    });
    await photos().put(heldPhoto({ inspectionClientUuid: draft.clientUuid }));
    const { container } = await renderAndReadQueues();
    expect(container).toBeEmptyDOMElement();

    await queueDraft({
      granularityMm: 1,
      deviceId: "d",
      appVersion: "0",
      rigCells: [cellKey("v1", "p1")],
      submittedAt: "2026-12-07T06:05:00Z",
    });

    expect(await screen.findByText("1 photo waiting to send")).toBeInTheDocument();
    expect(screen.getByText("1 inspection waiting to send")).toBeInTheDocument();
  });
});
