import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router";

import { ActorProvider } from "./ActorProvider";
import { AuthGate } from "./AuthGate";
import { fetchMe } from "./me";
import { SignOutButton } from "./SignOutButton";
import { ApiError } from "../api/apiError";
import { officeQueryClient } from "../api/queryClient";
import { clearDraft, db, startDraft } from "../capture/draft";
import type { HeldWork, OutboxState } from "../capture/outbox";
import { heldInspection, heldPhoto, me } from "../test/fixtures";
import authCss from "./auth.css?raw";

vi.mock("./oidc", () => ({
  signOut: vi.fn(() => Promise.resolve()),
  signIn: vi.fn(),
  completeSignIn: vi.fn(),
  renew: vi.fn(),
}));
vi.mock("./me", () => ({ fetchMe: vi.fn() }));

function renderButton() {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <SignOutButton />
        <Routes>
          <Route path="/" element={null} />
          <Route path="/capture/:vehicleId" element={<p>the open inspection</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  window.localStorage.setItem("tyre.dev.auth", "bearer");
  window.localStorage.setItem("tyre.auth.subject", "oid-a");
  await db.open();
  await clearDraft();
  await db.table("outbox").clear();
  await db.table("photos").clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

function heldEntry(clientUuid: string, state: OutboxState) {
  return heldInspection(clientUuid, {
    state,
    attempts: 1,
    nextAttemptAt: 0,
    lastStatus: 409,
    driverSubject: "oid-a",
  });
}

function openDraft() {
  return startDraft({
    driverSubject: "oid-a",
    vehicleId: "v1",
    taskId: null,
    startedAt: "2026-09-30T06:00:00Z",
  });
}

describe("SignOutButton (PD-S3)", () => {
  it("is not offered when nobody has signed in on this phone, or under the DEV header path", () => {
    window.localStorage.removeItem("tyre.auth.subject");
    const { unmount } = renderButton();
    expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
    unmount();
    window.localStorage.setItem("tyre.auth.subject", "oid-a");
    window.localStorage.removeItem("tyre.dev.auth");
    renderButton();
    expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull();
  });

  it("refuses while a draft is held, and says to finish it", async () => {
    await openDraft();
    renderButton();
    await userEvent.setup().click(screen.getByRole("button", { name: "Sign out" }));

    await vi.waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "You can't sign out yet. An inspection is still open on this phone. Finish it, then sign out.",
      ),
    );
    const oidc = await import("./oidc");
    expect(oidc.signOut).not.toHaveBeenCalled();
  });

  it("names the draft and the entries when both are held", async () => {
    await openDraft();
    await db.table("outbox").put(heldEntry("u1", "queued"));
    const { unmount } = renderButton();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await vi.waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "You can't sign out yet. An inspection is still open on this phone. Finish it. 1 more inspection is on this phone too. Sign out once they have all sent, or remove any the office refused.",
      ),
    );
    unmount();

    await db.table("outbox").put(heldEntry("u2", "failed"));
    renderButton();
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await vi.waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        "You can't sign out yet. An inspection is still open on this phone. Finish it. 2 more inspections are on this phone too. Sign out once they have all sent, or remove any the office refused.",
      ),
    );
  });

  it("counts every held entry and uses the plural", async () => {
    await db.table("outbox").bulkPut([heldEntry("u1", "queued"), heldEntry("u2", "sending")]);
    renderButton();
    await userEvent.setup().click(screen.getByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "You can't sign out yet. 2 inspections are still on this phone. Sign out once they have sent, or remove any the office refused.",
    );
  });

  it("refuses while a refused entry is held too", async () => {
    await db.table("outbox").put(heldEntry("u1", "failed"));
    renderButton();
    await userEvent.setup().click(screen.getByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("status")).toHaveTextContent(/still on this phone/);
  });

  async function refusal(): Promise<string> {
    const { unmount } = renderButton();
    await userEvent.setup().click(screen.getByRole("button", { name: "Sign out" }));
    let text = "";
    await vi.waitFor(() => {
      text = screen.getByRole("status").textContent ?? "";
      expect(text).not.toBe("");
    });
    unmount();
    return text;
  }

  it("refuses while only photographs are held, in the singular and the plural", async () => {
    await db.table("photos").put(heldPhoto({ clientUuid: "ph1" }));
    expect(await refusal()).toBe(
      "You can't sign out yet. 1 photo is still on this phone. Sign out once it has sent, or remove it if it could not be sent.",
    );
    await db.table("photos").put(heldPhoto({ clientUuid: "ph2" }));
    expect(await refusal()).toBe(
      "You can't sign out yet. 2 photos are still on this phone. Sign out once they have sent, or remove any that could not be sent.",
    );
    const oidc = await import("./oidc");
    expect(oidc.signOut).not.toHaveBeenCalled();
  });

  it("adds the photographs to an inspection's refusal", async () => {
    await db.table("outbox").put(heldEntry("u1", "queued"));
    await db.table("photos").put(heldPhoto({ clientUuid: "ph1" }));
    expect(await refusal()).toBe(
      "You can't sign out yet. 1 inspection is still on this phone. Sign out once it has sent, or remove it if the office refused it. 1 photo is on this phone too.",
    );
    await openDraft();
    await db.table("photos").put(heldPhoto({ clientUuid: "ph2" }));
    expect(await refusal()).toBe(
      "You can't sign out yet. An inspection is still open on this phone. Finish it. 1 more inspection is on this phone too. Sign out once they have all sent, or remove any the office refused. 2 photos are on this phone too.",
    );
  });

  it("signs out when nothing is held", async () => {
    renderButton();
    await userEvent.setup().click(screen.getByRole("button", { name: "Sign out" }));
    const oidc = await import("./oidc");
    await vi.waitFor(() => expect(oidc.signOut).toHaveBeenCalledTimes(1));
  });

  it("signs out when the held work cannot be read", async () => {
    vi.spyOn(db, "table").mockImplementation(() => {
      throw new Error("storage unavailable");
    });
    renderButton();
    await userEvent.setup().click(screen.getByRole("button", { name: "Sign out" }));
    const oidc = await import("./oidc");
    await vi.waitFor(() => expect(oidc.signOut).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("status")).toHaveTextContent("");
  });

  it("signs out when only the draft read fails", async () => {
    const draft = await import("../capture/draft");
    vi.spyOn(draft, "loadDraft").mockRejectedValue(new Error("storage unavailable"));
    renderButton();
    await userEvent.setup().click(screen.getByRole("button", { name: "Sign out" }));
    const oidc = await import("./oidc");
    await vi.waitFor(() => expect(oidc.signOut).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("status")).toHaveTextContent("");
  });

  it("does not stick when only the local sign-out worked", async () => {
    const oidc = await import("./oidc");
    vi.mocked(oidc.signOut).mockImplementationOnce(() => {
      window.localStorage.removeItem("tyre.auth.subject");
      return Promise.resolve();
    });
    renderButton();
    await userEvent.setup().click(screen.getByRole("button", { name: "Sign out" }));
    await vi.waitFor(() => expect(oidc.signOut).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(screen.queryByRole("button", { name: "Sign out" })).toBeNull());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says that a sign-out storage refused did not finish, and offers it again", async () => {
    const oidc = await import("./oidc");
    vi.mocked(oidc.signOut).mockImplementationOnce(() => {
      window.localStorage.removeItem("tyre.auth.subject");
      return Promise.reject(new DOMException("blocked", "SecurityError"));
    });
    renderButton();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Sign out" }));

    await vi.waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("Sign-out did not finish. Try again."),
    );
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await vi.waitFor(() => expect(oidc.signOut).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  });

  it("stays, busy and with the focus, while a first or a repeated sign-out works", async () => {
    const oidc = await import("./oidc");
    let refuse: (reason: Error) => void = () => undefined;
    const pendingSignOut = () => {
      window.localStorage.removeItem("tyre.auth.subject");
      return new Promise<void>((_, reject) => (refuse = reject));
    };
    vi.mocked(oidc.signOut)
      .mockImplementationOnce(pendingSignOut)
      .mockImplementationOnce(pendingSignOut);
    renderButton();
    const user = userEvent.setup();
    const button = screen.getByRole("button", { name: "Sign out" });

    for (const attempt of [1, 2]) {
      await user.click(button);
      await vi.waitFor(() => expect(oidc.signOut).toHaveBeenCalledTimes(attempt));
      expect(button).toBeInTheDocument();
      expect(button).toHaveAttribute("aria-disabled", "true");
      expect(button).toHaveFocus();

      refuse(new DOMException("blocked", "SecurityError"));
      expect(await screen.findByText("Sign-out did not finish. Try again.")).toBeInTheDocument();
      expect(button).toHaveFocus();
    }
  });

  it("is tappable again once the sign-out settles", async () => {
    renderButton();
    await userEvent.setup().click(screen.getByRole("button", { name: "Sign out" }));
    const oidc = await import("./oidc");
    await vi.waitFor(() => expect(oidc.signOut).toHaveBeenCalledTimes(1));
    await vi.waitFor(() =>
      expect(screen.getByRole("button", { name: "Sign out" })).not.toHaveAttribute("aria-disabled"),
    );
  });

  it("keeps keyboard focus while the guard reads, and ignores a second tap", async () => {
    renderButton();
    const user = userEvent.setup();
    const button = screen.getByRole("button", { name: "Sign out" });
    button.focus();
    await user.click(button);
    expect(button).toHaveFocus();
    expect(button).not.toBeDisabled();
    const oidc = await import("./oidc");
    await vi.waitFor(() => expect(oidc.signOut).toHaveBeenCalledTimes(1));
  });

  it("marks the button aria-disabled while pending and ignores taps", async () => {
    let release: (held: HeldWork) => void = () => undefined;
    const outbox = await import("../capture/outbox");
    vi.spyOn(outbox, "heldWorkOrNone").mockImplementation(
      () => new Promise<HeldWork>((resolve) => (release = resolve)),
    );
    renderButton();
    const user = userEvent.setup();
    const button = screen.getByRole("button", { name: "Sign out" });
    await user.click(button);
    expect(button).toHaveAttribute("aria-disabled", "true");
    await user.click(button);
    release({ draft: null, entries: 0, photos: 0 });
    const oidc = await import("./oidc");
    await vi.waitFor(() => expect(oidc.signOut).toHaveBeenCalledTimes(1));
    expect(outbox.heldWorkOrNone).toHaveBeenCalledTimes(1);
  });

  it("says Sign out while the guard reads, and Signing out only once it has passed", async () => {
    let release: (held: HeldWork) => void = () => undefined;
    const outbox = await import("../capture/outbox");
    vi.spyOn(outbox, "heldWorkOrNone").mockImplementation(
      () => new Promise<HeldWork>((resolve) => (release = resolve)),
    );
    const oidc = await import("./oidc");
    vi.mocked(oidc.signOut).mockImplementationOnce(() => new Promise(() => undefined));
    renderButton();
    const button = screen.getByRole("button", { name: "Sign out" });
    await userEvent.setup().click(button);

    expect(button).toHaveAttribute("aria-disabled", "true");
    expect(button).toHaveAccessibleName("Sign out");

    release({ draft: null, entries: 0, photos: 0 });
    await vi.waitFor(() => expect(button).toHaveAccessibleName("Signing out…"));
    expect(button).toHaveAttribute("aria-disabled", "true");
  });

  it("keeps the live region mounted while empty", () => {
    renderButton();
    expect(screen.getByRole("status")).toHaveTextContent("");
  });

  it("keeps the empty live region in the accessibility tree under auth.css", () => {
    const style = document.createElement("style");
    style.textContent = authCss;
    document.head.append(style);
    try {
      renderButton();
      expect(screen.getByRole("status")).toHaveTextContent("");
    } finally {
      style.remove();
    }
  });

  it("empties the live region before a repeat refusal so it is announced again", async () => {
    await db.table("outbox").put(heldEntry("u1", "failed"));
    renderButton();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await screen.findByText(/still on this phone/);
    const seen: string[] = [];
    const region = screen.getByRole("status");
    const observer = new MutationObserver(() => seen.push(region.textContent ?? ""));
    observer.observe(region, { childList: true, characterData: true, subtree: true });
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await vi.waitFor(() => expect(seen.at(-1)).toMatch(/still on this phone/));
    observer.disconnect();
    expect(seen).toContain("");
  });

  it("clears a refusal once the work has gone", async () => {
    await db.table("outbox").put(heldEntry("u1", "failed"));
    renderButton();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await screen.findByText(/still on this phone/);
    await db.table("outbox").clear();
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    const oidc = await import("./oidc");
    await vi.waitFor(() => expect(oidc.signOut).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("status")).toHaveTextContent("");
  });
});

describe("a sign-out the page outlives", () => {
  it("asks /api/me again and shows the sign-in screen, not the old actor", async () => {
    vi.mocked(fetchMe)
      .mockResolvedValueOnce(me({ displayName: "Driver A" }))
      .mockRejectedValue(new ApiError(401, "x", "unauthorized"));
    const oidc = await import("./oidc");
    vi.mocked(oidc.signOut).mockImplementationOnce(() => {
      window.localStorage.removeItem("tyre.auth.subject");
      return Promise.resolve();
    });
    render(
      <QueryClientProvider client={officeQueryClient()}>
        <ActorProvider>
          <SignOutButton />
          <AuthGate>
            <p>the routes</p>
          </AuthGate>
        </ActorProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText("the routes")).toBeInTheDocument();

    await userEvent.setup().click(screen.getByRole("button", { name: "Sign out" }));

    expect(await screen.findByRole("heading", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.queryByText("the routes")).toBeNull();
    expect(fetchMe).toHaveBeenCalledTimes(2);
  });
});

describe("the way back from a refused sign-out (TYRE-319)", () => {
  it("links a refused sign-out to the held inspection, outside the announced words", async () => {
    const outbox = await import("../capture/outbox");
    vi.spyOn(outbox, "heldWorkOrNone").mockResolvedValue({
      draft: {
        vehicleId: "v1",
        taskId: "k1",
        fleetNumber: "BAC039SP",
        startedAt: "2026-11-20T06:00:00.000Z",
        driverSubject: "oid-a",
        legacy: false,
        tally: { kind: "count", fleetNumber: null, read: 0 },
      },
      entries: 0,
      photos: 0,
    });
    renderButton();
    await userEvent.setup().click(screen.getByRole("button", { name: "Sign out" }));

    const link = await screen.findByRole("link", { name: "Go to it" });
    expect(link).toHaveAttribute("href", "/capture/v1?taskId=k1");
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent(/still open on this phone/);
    expect(status).not.toContainElement(link);
  });

  it("opens the held inspection inside the app, and takes the refusal down", async () => {
    await openDraft();
    renderButton();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await user.click(await screen.findByRole("link", { name: "Go to it" }));

    expect(screen.getByText("the open inspection")).toBeInTheDocument();
    expect(screen.queryByText(/still open on this phone/)).toBeNull();
    expect(screen.queryByRole("link", { name: "Go to it" })).toBeNull();
  });

  it("offers no link to a draft stamped for another driver", async () => {
    await startDraft({
      driverSubject: "oid-b",
      vehicleId: "v1",
      taskId: "k1",
      startedAt: "2026-11-20T06:00:00.000Z",
    });
    renderButton();
    await userEvent.setup().click(screen.getByRole("button", { name: "Sign out" }));

    expect(await screen.findByText(/still open on this phone/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Go to it" })).toBeNull();
  });

  it("says another driver's draft belongs to them, whether or not entries are held too", async () => {
    await startDraft({
      driverSubject: "oid-b",
      vehicleId: "v1",
      taskId: "k1",
      startedAt: "2026-11-20T06:00:00.000Z",
    });
    const { unmount } = renderButton();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await vi.waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        "You can't sign out yet. An inspection is still open on this phone. It belongs to another driver; they sign in to finish it.",
      ),
    );
    unmount();

    await db.table("outbox").put(heldEntry("u1", "queued"));
    renderButton();
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    await vi.waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        "You can't sign out yet. An inspection is still open on this phone. It belongs to another driver; they sign in to finish it. 1 more inspection is on this phone too. Sign out once they have all sent, or remove any the office refused.",
      ),
    );
    expect(screen.getByRole("status").textContent).not.toContain("Finish it");
  });

  it.each([
    {
      draft: "links to a draft from before drafts named their driver",
      legacy: true,
      href: "/capture/v1",
    },
    { draft: "gives no link to a draft that names no driver", legacy: false, href: null },
  ])("$draft", async ({ legacy, href }) => {
    const outbox = await import("../capture/outbox");
    vi.spyOn(outbox, "heldWorkOrNone").mockResolvedValue({
      draft: {
        vehicleId: "v1",
        taskId: null,
        fleetNumber: null,
        startedAt: "2026-11-20T06:00:00.000Z",
        driverSubject: null,
        legacy,
        tally: { kind: "count", fleetNumber: null, read: 0 },
      },
      entries: 0,
      photos: 0,
    });
    renderButton();
    await userEvent.setup().click(screen.getByRole("button", { name: "Sign out" }));

    expect(await screen.findByText(/still open on this phone/)).toBeInTheDocument();
    const link = screen.queryByRole("link", { name: "Go to it" });
    expect(link?.getAttribute("href") ?? null).toBe(href);
  });

  it.each([
    {
      entries: 0,
      words:
        "You can't sign out yet. An inspection is still open on this phone. No driver is named on it, so no one can finish or send it.",
    },
    {
      entries: 1,
      words:
        "You can't sign out yet. An inspection is still open on this phone. No driver is named on it, so no one can finish or send it. 1 more inspection is on this phone too.",
    },
    {
      entries: 2,
      words:
        "You can't sign out yet. An inspection is still open on this phone. No driver is named on it, so no one can finish or send it. 2 more inspections are on this phone too.",
    },
  ])(
    "says an unstamped draft names no driver, and never says to finish it, with $entries entries",
    async ({ entries, words }) => {
      const outbox = await import("../capture/outbox");
      vi.spyOn(outbox, "heldWorkOrNone").mockResolvedValue({
        draft: {
          vehicleId: "v1",
          taskId: null,
          fleetNumber: null,
          startedAt: "2026-11-20T06:00:00.000Z",
          driverSubject: null,
          legacy: false,
          tally: { kind: "count", fleetNumber: null, read: 0 },
        },
        entries,
        photos: 0,
      });
      renderButton();
      await userEvent.setup().click(screen.getByRole("button", { name: "Sign out" }));

      await vi.waitFor(() => expect(screen.getByRole("status").textContent).toBe(words));
      expect(screen.getByRole("status").textContent).not.toContain("Finish it");
      expect(screen.getByRole("status").textContent).not.toContain("another driver");
    },
  );

  it("offers no link when only outbox entries are held", async () => {
    const outbox = await import("../capture/outbox");
    vi.spyOn(outbox, "heldWorkOrNone").mockResolvedValue({ draft: null, entries: 2, photos: 0 });
    renderButton();
    await userEvent.setup().click(screen.getByRole("button", { name: "Sign out" }));

    expect(await screen.findByText(/2 inspections are still on this phone/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Go to it" })).toBeNull();
  });
});
