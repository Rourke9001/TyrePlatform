import { focusManager, onlineManager, type QueryClient } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Fragment, StrictMode, useState, useSyncExternalStore, type ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { apiGet, ApiError } from "../api/client";
import { askOnce } from "../api/answerOf";
import { TimedOut } from "../api/deadline";
import { officeQueryClient } from "../api/queryClient";
import { allowFreshTokenAgain } from "../api/token";
import { fakeServer, held, ok, refuse, type Answer } from "../test/fakeServer";
import { renderWithActor } from "../test/fixtures";
import { offTheNetwork, withoutSignal } from "../test/withoutSignal";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { PageHeader } from "../ui/PageHeader";
import { Load, type Loadable, type Reading } from "./Load";

vi.mock("../api/token", { spy: true });

const TRUCK = "GET /api/trucks/1";
const COLOURS = "GET /api/colours";
const TRIP = "GET /api/trip";

const JUST_READ = new Date("2026-12-28T11:52:00Z");
const NOW = new Date("2026-12-28T12:10:00Z");

const cutOff: Answer = () => Promise.reject(new TimedOut("request"));
const unreachable: Answer = () => new Response("<h1>Bad gateway</h1>", { status: 502 });
const ourFault = refuse(500, "internal", "pool closed");
const notRenewed = refuse(503, "auth_unavailable", "the key set could not be read");
const signedOut: Answer = () => Promise.reject(new ApiError(401, "signed out", "signed_out"));
const refused = refuse(403, "forbidden", "not yours");
const missing = refuse(404, "not_found", "no such truck");
const noSetting = refuse(409, "TY005", "the removal threshold is not set.");

const truck = (id = "1"): Loadable<{ name: string }> => ({
  what: "this truck",
  list: { label: "Units", to: "/fleet" },
  queryKey: ["truck", id],
  queryFn: () => apiGet(`/api/trucks/${id}`),
});
const read = (what: string, path: string): Loadable<string> => ({
  what,
  queryKey: [path],
  queryFn: () => apiGet(`/api/${path}`),
});
const colours = read("the colours of the tyres", "colours");
const trip = read("its trip", "trip");

function Note() {
  const [text, setText] = useState("");
  return (
    <label>
      Note
      <input value={text} onChange={(event) => setText(event.target.value)} />
    </label>
  );
}

const truckPage = (inside?: ReactNode, id?: string) => (
  <Load of={truck(id)}>
    {({ name }) => (
      <>
        <PageHeader title={name} />
        <Note />
        {inside}
      </>
    )}
  </Load>
);

const part = (of: Loadable<string>, name = "Part") => (
  <section aria-label={name}>
    <Load of={of} beside>
      {(value) => <p>{value ?? "nothing yet"}</p>}
    </Load>
  </section>
);

function fastClient(): QueryClient {
  const client = officeQueryClient();
  const { queries } = client.getDefaultOptions();
  client.setDefaultOptions({ queries: { ...queries, retryDelay: 0 } });
  return client;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: JUST_READ });
});

afterEach(() => {
  vi.useRealTimers();
  onlineManager.setOnline(true);
  focusManager.setFocused(undefined);
  vi.mocked(allowFreshTokenAgain).mockClear();
});

describe.each([
  ["drawn once", Fragment],
  ["under StrictMode", StrictMode],
])("Load, %s", (_, Frame) => {
  function show(ui: ReactNode) {
    const client = fastClient();
    let page = ui;
    let changed: () => void = () => undefined;
    const watch = (watcher: () => void) => {
      changed = watcher;
      return () => undefined;
    };
    const Page = () => useSyncExternalStore(watch, () => page);
    renderWithActor(
      <Frame>
        <Page />
      </Frame>,
      { client, withRouter: true },
    );
    const turnTo = (next: ReactNode) =>
      act(() => {
        page = next;
        changed();
      });
    return { client, turnTo };
  }

  async function refreshed(client: QueryClient) {
    vi.setSystemTime(NOW);
    await act(() => client.invalidateQueries());
  }

  const again = () => screen.getByRole("button", { name: "Check again" });

  describe("nothing in hand", () => {
    const rows: [string, Answer, string, string, string | null][] = [
      [
        "no answer",
        unreachable,
        "We could not load",
        "The server could not be reached. Check your connection, then try again.",
        "Try again",
      ],
      ["failed", ourFault, "We could not load", "Something went wrong on our side.", "Try again"],
      [
        "the sign-in could not be renewed",
        notRenewed,
        "We could not confirm your sign-in, so we could not load",
        "",
        "Try again",
      ],
      [
        "a setting with no value",
        noSetting,
        "We could not load",
        "The removal threshold is not set.",
        "Try again",
      ],
      ["signed out", signedOut, "We could not load", "", null],
      ["refused", refused, "You are not allowed to see", "Ask a controller if you need it.", null],
    ];

    it.each(rows)("a whole page: %s", async (_, answer, lead, rest, button) => {
      fakeServer({ [TRUCK]: answer });
      show(truckPage());
      expect(screen.getByText("Loading this truck…")).toBeVisible();
      expect(
        await screen.findByRole("heading", { level: 1, name: `${lead} this truck.` }),
      ).toBeVisible();
      expect(screen.getAllByRole("alert")).toHaveLength(1);
      expect(screen.getByRole("alert")).toHaveTextContent(`${lead} this truck.${rest}`);
      expect(screen.queryByLabelText("Note")).toBeNull();
      expect(screen.queryAllByRole("button").map((b) => b.textContent)).toEqual(
        button === null ? [] : [button],
      );
    });

    it.each(rows)("a part: %s", async (_, answer, lead, rest, button) => {
      fakeServer({ [TRUCK]: ok({ name: "SBX-H01" }), [TRIP]: answer });
      show(truckPage(part(trip)));
      const place = await screen.findByRole("region", { name: "Part" });
      expect(place).toHaveTextContent(/^Loading its trip…nothing yet$/);
      const alert = await within(place).findByRole("alert");
      expect(alert).toHaveTextContent(`${lead} its trip.${rest}`);
      expect(within(place).getByText("nothing yet")).toBeVisible();
      expect(screen.getAllByRole("alert")).toHaveLength(1);
      expect(screen.getAllByRole("heading")).toHaveLength(1);
      expect(
        within(place)
          .queryAllByRole("button")
          .map((b) => b.textContent),
      ).toEqual(button === null ? [] : [button]);
    });

    it("404 or 400 on a list is a failure, and is asked once", async () => {
      const server = fakeServer({ [TRIP]: missing, [COLOURS]: refuse(400, "bad_request", "no") });
      show(
        <>
          {part(trip, "Trip")}
          {part(colours, "Colours")}
        </>,
      );
      await waitFor(() => expect(screen.getAllByRole("alert")).toHaveLength(2));
      for (const alert of screen.getAllByRole("alert")) {
        expect(alert).toHaveTextContent("Something went wrong on our side.");
      }
      expect(server.sent(TRIP)).toHaveLength(1);
      expect(server.sent(COLOURS)).toHaveLength(1);
    });

    it("no signal is said after the first request, whole and beside, and fills in by itself", async () => {
      const again = held();
      fakeServer({ [TRUCK]: again.answer, [TRIP]: ok("to Durban") });
      const { turnTo } = show(<p>another page</p>);
      await offTheNetwork(async () => {
        turnTo(
          <>
            {truckPage()}
            {part(trip)}
          </>,
        );
        expect(
          await screen.findByRole("heading", { level: 1, name: "You have no signal." }),
        ).toBeVisible();
        expect(screen.getByText("We will load this truck when it is back.")).toBeVisible();
        expect(screen.getByText("We will load its trip when it is back.")).toBeVisible();
        expect(screen.queryByRole("button")).toBeNull();
      });
      expect(await screen.findByText("Loading this truck…")).toBeVisible();
      expect(await screen.findByText("to Durban")).toBeVisible();
      expect(screen.queryByRole("alert")).toBeNull();
      again.settle(ok({ name: "SBX-H01" }));
      expect(await screen.findByRole("heading", { name: "SBX-H01" })).toBeVisible();
    });

    it("a slow read without signal says so, and fills in by itself too", async () => {
      const again = held();
      fakeServer({ [TRIP]: again.answer });
      const { turnTo } = show(<p>another page</p>);
      await offTheNetwork(async () => {
        turnTo(part({ ...trip, retry: askOnce }));
        expect(await screen.findByText("You have no signal.")).toBeVisible();
      });
      expect(await screen.findByText("Loading its trip…")).toBeVisible();
      again.settle(ok("to Durban"));
      expect(await screen.findByText("to Durban")).toBeVisible();
    });

    it("shows what the server sends when the browser is wrong about the signal", async () => {
      fakeServer({ [TRUCK]: ok({ name: "SBX-H01" }), [TRIP]: ourFault });
      const { turnTo } = show(<p>another page</p>);
      await withoutSignal(async () => {
        turnTo(truckPage(part(trip)));
        expect(await screen.findByRole("heading", { name: "SBX-H01" })).toBeVisible();
        const alert = await screen.findByRole("alert");
        expect(alert).toHaveTextContent(
          "We could not load its trip.Something went wrong on our side.",
        );
        const button = screen.getByRole("button", { name: "Try again" });
        await userEvent.click(button);
        expect(await screen.findByText("We still could not load its trip.")).toBeVisible();
        expect(button).not.toHaveAttribute("aria-busy");
        expect(button).toHaveFocus();
      });
    });

    it("a try cut off after its ten seconds is said then, and a later try fills the page in", async () => {
      const second = held();
      const server = fakeServer({ [TRUCK]: [cutOff, second.answer] });
      show(truckPage());
      expect(await screen.findByRole("alert")).toHaveTextContent(
        "The server could not be reached.",
      );
      expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
      await waitFor(() => expect(server.sent(TRUCK)).toHaveLength(2));

      second.settle(ok({ name: "SBX-H01" }));
      expect(await screen.findByRole("heading", { name: "SBX-H01" })).toBeVisible();
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("Try again leaves the try that hangs, asks at once, and says still after a second cut-off", async () => {
      const hangs = held();
      const third = held();
      const fourth = held();
      const server = fakeServer({ [TRUCK]: [cutOff, hangs.answer, third.answer, fourth.answer] });
      show(truckPage());
      const button = await screen.findByRole("button", { name: "Try again" });
      await waitFor(() => expect(server.sent(TRUCK)).toHaveLength(2));

      await userEvent.click(button);
      expect(server.sent(TRUCK)).toHaveLength(3);
      expect(button).toHaveAttribute("aria-busy", "true");
      expect(button).toHaveFocus();
      expect(screen.getByRole("alert")).toHaveTextContent("We could not load this truck.");

      third.settle(cutOff);
      expect(await screen.findByText("We still could not load this truck.")).toBeVisible();
      expect(button).not.toHaveAttribute("aria-busy");

      fourth.settle(ok({ name: "SBX-H01" }));
      expect(await screen.findByRole("heading", { name: "SBX-H01" })).toHaveFocus();
    });

    it("asks for a new sign-in with the press, and for nothing before it", async () => {
      const server = fakeServer({ [TRUCK]: notRenewed });
      show(truckPage());
      const button = await screen.findByRole("button", { name: "Try again" });
      expect(allowFreshTokenAgain).not.toHaveBeenCalled();
      server.now(TRUCK, ok({ name: "SBX-H01" }));
      await userEvent.click(button);
      expect(allowFreshTokenAgain).toHaveBeenCalledOnce();
      expect(await screen.findByRole("heading", { name: "SBX-H01" })).toBeVisible();
    });

    it("stays while the read is asked again by itself", async () => {
      const server = fakeServer({ [TRUCK]: ourFault });
      const { client } = show(truckPage());
      await screen.findByText("We could not load this truck.");
      const before = server.sent(TRUCK).length;
      const answer = held();
      server.now(TRUCK, answer.answer);
      act(() => void client.invalidateQueries());
      await waitFor(() => expect(server.sent(TRUCK)).toHaveLength(before + 1));
      expect(screen.getByText("We could not load this truck.")).toBeVisible();
      expect(screen.getByRole("button", { name: "Try again" })).not.toHaveAttribute("aria-busy");
      answer.settle(ok({ name: "SBX-H01" }));
      expect(await screen.findByRole("heading", { name: "SBX-H01" })).toBeVisible();
    });

    it("does not blame the signal while the tab is hidden", async () => {
      const server = fakeServer({ [TRUCK]: [ourFault, ok({ name: "SBX-H01" })] });
      act(() => focusManager.setFocused(false));
      const { client } = show(truckPage());
      await waitFor(() => expect(client.getQueryState(["truck", "1"])?.fetchStatus).toBe("paused"));
      expect(screen.getByText("Loading this truck…")).toBeVisible();
      expect(screen.queryByRole("alert")).toBeNull();
      act(() => focusManager.setFocused(true));
      expect(await screen.findByRole("heading", { name: "SBX-H01" })).toBeVisible();
      expect(server.sent(TRUCK)).toHaveLength(2);
    });

    it("a failure of another kind behind the cut-off does not take the sentence away", async () => {
      const third = held();
      const server = fakeServer({ [TRUCK]: [cutOff, ourFault, third.answer] });
      show(truckPage());
      await waitFor(() => expect(server.sent(TRUCK)).toHaveLength(3));
      expect(screen.getByRole("alert")).toHaveTextContent("The server could not be reached.");
      third.settle(ok({ name: "SBX-H01" }));
      expect(await screen.findByRole("heading", { name: "SBX-H01" })).toBeVisible();
    });
  });

  describe("something in hand", () => {
    it.each<[string, Answer, string]>([
      [
        "no answer",
        unreachable,
        "We could not check this truck.The server could not be reached. What you see was read at 13:52.",
      ],
      ["failed", ourFault, "We could not check this truck.What you see was read at 13:52."],
      [
        "the sign-in could not be renewed",
        notRenewed,
        "We could not confirm your sign-in, so we could not check this truck.What you see was read at 13:52.",
      ],
      [
        "a setting with no value",
        noSetting,
        "We could not check this truck.The removal threshold is not set. What you see was read at 13:52.",
      ],
    ])("a page keeps itself and the typed words: %s", async (_, answer, words) => {
      const server = fakeServer({ [TRUCK]: ok({ name: "SBX-H01" }) });
      const { client } = show(truckPage());
      await userEvent.type(await screen.findByLabelText("Note"), "flat on the left");

      server.now(TRUCK, answer);
      await refreshed(client);
      expect(await screen.findByRole("alert")).toHaveTextContent(words);
      expect(screen.getByRole("heading", { level: 1, name: "SBX-H01" })).toBeVisible();
      expect(screen.getAllByRole("heading")).toHaveLength(1);
      expect(screen.getByLabelText("Note")).toHaveValue("flat on the left");
      expect(screen.getByLabelText("Note")).toHaveFocus();
      expect(again()).toBeEnabled();
    });

    it("Check again is busy, says still, and gives the focus to the heading when it works", async () => {
      const server = fakeServer({ [TRUCK]: ok({ name: "SBX-H01" }) });
      const { client } = show(truckPage());
      await screen.findByRole("heading", { name: "SBX-H01" });
      server.now(TRUCK, ourFault);
      await refreshed(client);
      await screen.findByText("We could not check this truck.");

      const answer = held();
      server.now(TRUCK, [answer.answer, ourFault]);
      await userEvent.click(again());
      expect(again()).toHaveAttribute("aria-busy", "true");
      expect(screen.getByText("We could not check this truck.")).toBeVisible();
      answer.settle(ourFault);
      expect(await screen.findByText("We still could not check this truck.")).toBeVisible();
      expect(again()).not.toHaveAttribute("aria-busy");

      const second = held();
      server.now(TRUCK, second.answer);
      await userEvent.click(again());
      expect(again()).toHaveAttribute("aria-busy", "true");
      expect(screen.getByText("We still could not check this truck.")).toBeVisible();
      second.settle(ok({ name: "SBX-H02" }));
      const heading = await screen.findByRole("heading", { name: "SBX-H02" });
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
      expect(heading).toHaveFocus();
    });

    it("leaves the focus where the person took it", async () => {
      const server = fakeServer({ [TRUCK]: ok({ name: "SBX-H01" }) });
      const { client } = show(truckPage());
      await screen.findByRole("heading", { name: "SBX-H01" });
      server.now(TRUCK, ourFault);
      await refreshed(client);
      const answer = held();
      server.now(TRUCK, answer.answer);
      await userEvent.click(await screen.findByRole("button", { name: "Check again" }));
      await userEvent.type(screen.getByLabelText("Note"), "x");
      answer.settle(ok({ name: "SBX-H01" }));
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
      expect(screen.getByLabelText("Note")).toHaveFocus();
    });

    it("a refresh cut off after ten seconds is said then, and the notice goes when a later try works", async () => {
      const later = held();
      const server = fakeServer({ [TRUCK]: ok({ name: "SBX-H01" }) });
      const { client } = show(truckPage());
      await screen.findByRole("heading", { name: "SBX-H01" });
      server.now(TRUCK, [cutOff, later.answer]);
      vi.setSystemTime(NOW);
      act(() => void client.invalidateQueries());
      expect(await screen.findByText("We could not check this truck.")).toBeVisible();
      later.settle(ok({ name: "SBX-H02" }));
      expect(await screen.findByRole("heading", { name: "SBX-H02" })).toBeVisible();
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    });

    it("a new refresh is not judged by an older failure", async () => {
      const server = fakeServer({ [TRUCK]: ok({ name: "SBX-H01" }) });
      const { client } = show(truckPage());
      await screen.findByRole("heading", { name: "SBX-H01" });
      server.now(TRUCK, unreachable);
      await refreshed(client);
      await screen.findByRole("alert");
      server.now(TRUCK, ok({ name: "SBX-H01" }));
      await act(() => client.invalidateQueries());
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());

      const later = held();
      const before = server.sent(TRUCK).length;
      server.now(TRUCK, [ourFault, later.answer]);
      act(() => void client.invalidateQueries());
      await waitFor(() => expect(server.sent(TRUCK)).toHaveLength(before + 2));
      expect(screen.queryByRole("alert")).toBeNull();
      later.settle(ourFault);
      expect(await screen.findByText("We could not check this truck.")).toBeVisible();
    });

    it.each<[string, Answer, string]>([
      ["404", missing, "We could not find this truck.It may have been removed"],
      ["400", refuse(400, "bad_request", "no"), "We could not find this truck."],
      ["403", refused, "You are not allowed to see this truck.Ask a controller"],
    ])(
      "%s replaces the page after one request, with the way to the list",
      async (_, answer, words) => {
        const server = fakeServer({ [TRUCK]: ok({ name: "SBX-H01" }) });
        const { client } = show(truckPage());
        await userEvent.type(await screen.findByLabelText("Note"), "x");
        server.now(TRUCK, answer);
        await refreshed(client);
        expect(await screen.findByRole("alert")).toHaveTextContent(words);
        expect(screen.queryByLabelText("Note")).toBeNull();
        expect(screen.getByRole("link", { name: "Back to Units" })).toHaveAttribute(
          "href",
          "/fleet",
        );
        expect(screen.queryByRole("button")).toBeNull();
        expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
        expect(server.sent(TRUCK)).toHaveLength(2);
      },
    );

    it("a part that is refused goes alone, and the rest stays", async () => {
      const server = fakeServer({ [TRUCK]: ok({ name: "SBX-H01" }), [TRIP]: ok("to Durban") });
      const { client } = show(truckPage(part(trip)));
      await screen.findByText("to Durban");
      server.now(TRIP, refused);
      await refreshed(client);
      expect(await screen.findByText("You are not allowed to see its trip.")).toBeVisible();
      expect(screen.getByText("nothing yet")).toBeVisible();
      expect(screen.getByRole("heading", { name: "SBX-H01" })).toBeVisible();
      expect(screen.getAllByRole("alert")).toHaveLength(1);
    });

    it("signed out keeps the data and leaves the words to the shell", async () => {
      const server = fakeServer({ [TRUCK]: ok({ name: "SBX-H01" }) });
      const { client } = show(truckPage());
      await screen.findByRole("heading", { name: "SBX-H01" });
      server.now(TRUCK, signedOut);
      await refreshed(client);
      await waitFor(() => expect(client.isFetching()).toBe(0));
      expect(screen.getByRole("heading", { name: "SBX-H01" })).toBeVisible();
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("no signal says how old it is, with no button, once a read was due", async () => {
      fakeServer({ [TRUCK]: ok({ name: "SBX-H01" }) });
      const { client } = show(truckPage());
      await screen.findByRole("heading", { name: "SBX-H01" });
      await offTheNetwork(async () => {
        expect(screen.queryByRole("alert")).toBeNull();
        vi.setSystemTime(NOW);
        act(() => void client.invalidateQueries());
        expect(await screen.findByRole("alert")).toHaveTextContent(
          "You have no signal.What you see was read at 13:52.",
        );
        expect(screen.queryByRole("button")).toBeNull();
      });
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    });

    it("an old value that is wrong stays while it is asked and goes after the failure", async () => {
      const server = fakeServer({ [TRUCK]: ok({ name: "SBX-H01" }), [COLOURS]: ok("red") });
      const { client } = show(truckPage(part({ ...colours, oldIsWrong: true })));
      await screen.findByText("red");
      const answer = held();
      server.now(COLOURS, [answer.answer, ourFault]);
      act(() => void client.invalidateQueries({ queryKey: colours.queryKey }));
      await waitFor(() => expect(server.sent(COLOURS)).toHaveLength(2));
      expect(screen.getByText("red")).toBeVisible();

      answer.settle(ourFault);
      expect(await screen.findByText("We could not check the colours of the tyres.")).toBeVisible();
      expect(screen.queryByText("red")).toBeNull();
      expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
      expect(screen.getAllByRole("alert")).toHaveLength(1);
    });

    it("a page left after a failed refresh and opened again loses the notice when the read works", async () => {
      const server = fakeServer({ [TRUCK]: ok({ name: "SBX-H01" }) });
      const { client, turnTo } = show(truckPage());
      await screen.findByRole("heading", { name: "SBX-H01" });
      server.now(TRUCK, ourFault);
      await refreshed(client);
      await screen.findByRole("alert");

      turnTo(<p>another page</p>);
      expect(screen.queryByRole("alert")).toBeNull();
      const answer = held();
      server.now(TRUCK, answer.answer);
      turnTo(truckPage());
      expect(screen.getByRole("heading", { name: "SBX-H01" })).toBeVisible();
      expect(screen.getByRole("alert")).toHaveTextContent("We could not check this truck.");
      answer.settle(ok({ name: "SBX-H01" }));
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    });
  });

  describe("one notice for one page", () => {
    it("names each read once, says the oldest time, and one press asks them all", async () => {
      const server = fakeServer({ [TRUCK]: ok({ name: "SBX-H01" }), [TRIP]: ok("to Durban") });
      const { client, turnTo } = show(truckPage(part(trip)));
      await screen.findByText("to Durban");
      vi.setSystemTime(NOW);
      server.now(COLOURS, ok("red"));
      const page = truckPage(
        <>
          {part(trip)}
          {part(colours, "Colours")}
          {part(colours, "Colours again")}
        </>,
      );
      turnTo(page);
      expect(await screen.findAllByText("red")).toHaveLength(2);

      for (const line of [TRUCK, TRIP, COLOURS]) server.now(line, ourFault);
      await refreshed(client);
      expect(
        await screen.findByText(
          "We could not check this truck, its trip and the colours of the tyres.",
        ),
      ).toBeVisible();
      expect(screen.getByText("What you see was read at 13:52.")).toBeVisible();
      expect(screen.getAllByRole("alert")).toHaveLength(1);

      const before = server.sent(COLOURS).length;
      server.now(TRUCK, ok({ name: "SBX-H01" }));
      server.now(TRIP, ok("to Durban"));
      server.now(COLOURS, ok("amber"));
      await userEvent.click(again());
      expect(await screen.findAllByText("amber")).toHaveLength(2);
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
      expect(server.sent(COLOURS)).toHaveLength(before + 1);
    });

    it("names the page's own read first, also when the page was opened with everything kept", async () => {
      const server = fakeServer({ [TRUCK]: ok({ name: "SBX-H01" }), [TRIP]: ok("to Durban") });
      const { client, turnTo } = show(truckPage(part(trip)));
      await screen.findByText("to Durban");
      turnTo(<p>another page</p>);
      turnTo(truckPage(part(trip)));
      await waitFor(() => expect(client.isFetching()).toBe(0));
      for (const line of [TRUCK, TRIP]) server.now(line, ourFault);
      await refreshed(client);
      expect(await screen.findByText("We could not check this truck and its trip.")).toBeVisible();
    });

    it("says one name once, and says still only when each of them was asked again", async () => {
      const server = fakeServer({ [TRIP]: ok("to Durban"), [COLOURS]: ok("red") });
      const { client } = show(
        <>
          {part(trip)}
          {part({ ...colours, what: "its trip" })}
        </>,
      );
      await screen.findByText("to Durban");
      await screen.findByText("red");
      server.now(TRIP, ourFault);
      await refreshed(client);
      await userEvent.click(await screen.findByRole("button", { name: "Check again" }));
      expect(await screen.findByText("We still could not check its trip.")).toBeVisible();

      server.now(COLOURS, ourFault);
      await refreshed(client);
      expect(await screen.findByText("We could not check its trip.")).toBeVisible();
    });

    it("uncovers the field that has the focus when it grows over it", async () => {
      let top = 700;
      const grown = new Set<() => void>();
      vi.stubGlobal(
        "ResizeObserver",
        class {
          observe: () => void;
          constructor(changed: () => void) {
            this.observe = () => grown.add(changed);
          }
          disconnect = vi.fn();
        },
      );
      const uncovered = vi.fn();
      Element.prototype.scrollIntoView = uncovered;
      const place = vi
        .spyOn(Element.prototype, "getBoundingClientRect")
        .mockImplementation(function (this: Element) {
          return this.tagName === "INPUT"
            ? new DOMRect(0, 640, 300, 44)
            : new DOMRect(0, top, 0, 0);
        });
      try {
        const server = fakeServer({ [TRUCK]: ok({ name: "SBX-H01" }) });
        const { client } = show(truckPage());
        await userEvent.click(await screen.findByLabelText("Note"));
        server.now(TRUCK, ourFault);
        await refreshed(client);
        await screen.findByText("We could not check this truck.");
        expect(uncovered).not.toHaveBeenCalled();

        top = 660;
        act(() => grown.forEach((changed) => changed()));
        expect(uncovered.mock.contexts).toEqual([screen.getByLabelText("Note")]);
      } finally {
        place.mockRestore();
        vi.unstubAllGlobals();
        Reflect.deleteProperty(Element.prototype, "scrollIntoView");
      }
    });

    it("gives three names of twelve", async () => {
      const lists = Array.from({ length: 12 }, (_, i) => read(`list ${i + 1}`, `lists/${i + 1}`));
      const answers = (answer: Answer) =>
        Object.fromEntries(lists.map((_, i) => [`GET /api/lists/${i + 1}`, answer]));
      const server = fakeServer(answers(ok("here")));
      const { client } = show(lists.map((list) => <div key={list.what}>{part(list)}</div>));
      await waitFor(() => expect(screen.getAllByText("here")).toHaveLength(12));
      for (const [line, answer] of Object.entries(answers(ourFault))) server.now(line, answer);
      await refreshed(client);
      expect(
        await screen.findByText("We could not check list 1, list 2, list 3 and 9 more."),
      ).toBeVisible();
    });

    it("says the sign-in first, then no answer, then failed", async () => {
      const server = fakeServer({
        [TRUCK]: ok({ name: "SBX-H01" }),
        [TRIP]: ok("to Durban"),
        [COLOURS]: ok("red"),
      });
      const { client } = show(
        truckPage([trip, colours].map((of) => <div key={of.what}>{part(of)}</div>)),
      );
      await screen.findByText("red");
      await screen.findByText("to Durban");
      server.now(TRUCK, ourFault);
      server.now(TRIP, unreachable);
      server.now(COLOURS, notRenewed);
      await refreshed(client);
      const names = "this truck, its trip and the colours of the tyres";
      expect(
        await screen.findByText(
          `We could not confirm your sign-in, so we could not check ${names}.`,
        ),
      ).toBeVisible();

      server.now(COLOURS, ok("red"));
      await userEvent.click(again());
      expect(
        await screen.findByText("We still could not check this truck and its trip."),
      ).toBeVisible();
      expect(
        screen.getByText("The server could not be reached. What you see was read at 13:52."),
      ).toBeVisible();
    });
  });

  describe("an open question", () => {
    function Question({ inside }: { inside?: ReactNode }) {
      const [open, setOpen] = useState(false);
      const [reason, setReason] = useState("");
      return (
        <>
          <Button onClick={() => setOpen(true)}>Void</Button>
          <Dialog
            open={open}
            onClose={() => setOpen(false)}
            title="Void this inspection?"
            actions={<Button onClick={() => setOpen(false)}>Keep it</Button>}
          >
            <input
              aria-label="Reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
            {inside}
          </Dialog>
        </>
      );
    }

    it("holds the line and its button, also for a read of the page around it", async () => {
      const server = fakeServer({ [TRUCK]: ok({ name: "SBX-H01" }) });
      const { client } = show(truckPage(<Question />));
      await userEvent.click(await screen.findByRole("button", { name: "Void" }));
      const dialog = screen.getByRole("dialog");
      await userEvent.type(within(dialog).getByLabelText("Reason"), "wrong truck");

      server.now(TRUCK, ourFault);
      await refreshed(client);
      expect(await within(dialog).findByText("We could not check this truck.")).toBeVisible();
      expect(within(dialog).getByLabelText("Reason")).toHaveValue("wrong truck");
      expect(within(dialog).getByLabelText("Reason")).toHaveFocus();
      expect(screen.getAllByRole("alert")).toHaveLength(1);

      server.now(TRUCK, ok({ name: "SBX-H01" }));
      await userEvent.click(within(dialog).getByRole("button", { name: "Check again" }));
      await waitFor(() => expect(within(dialog).queryByRole("alert")).toBeNull());
      expect(dialog).toHaveFocus();
      expect(within(dialog).getByLabelText("Reason")).toHaveValue("wrong truck");
    });

    it("gives the line back to the page when it closes", async () => {
      const server = fakeServer({ [TRUCK]: ok({ name: "SBX-H01" }) });
      const { client } = show(truckPage(<Question />));
      await screen.findByRole("heading", { name: "SBX-H01" });
      server.now(TRUCK, ourFault);
      await refreshed(client);
      await screen.findByRole("alert");
      const opener = screen.getByRole("button", { name: "Void" });
      await userEvent.click(opener);
      expect(within(screen.getByRole("dialog")).getByRole("alert")).toBeVisible();
      await userEvent.click(screen.getByRole("button", { name: "Keep it" }));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.getByRole("alert")).toHaveTextContent("We could not check this truck.");
      expect(opener).toHaveFocus();
    });

    it("goes with a page that is refused, and the focus lands on the sentence", async () => {
      const server = fakeServer({ [TRUCK]: ok({ name: "SBX-H01" }) });
      const { client } = show(truckPage(<Question />));
      await userEvent.click(await screen.findByRole("button", { name: "Void" }));
      await userEvent.type(screen.getByLabelText("Reason"), "x");
      server.now(TRUCK, refused);
      await refreshed(client);
      expect(
        await screen.findByRole("heading", { name: "You are not allowed to see this truck." }),
      ).toHaveFocus();
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("a read of its own that fails says so in there, and one that is refused leaves the question", async () => {
      const server = fakeServer({ [TRUCK]: ok({ name: "SBX-H01" }), [TRIP]: refused });
      show(truckPage(<Question inside={part(trip)} />));
      await userEvent.click(await screen.findByRole("button", { name: "Void" }));
      const dialog = screen.getByRole("dialog");
      expect(await within(dialog).findByText("You are not allowed to see its trip.")).toBeVisible();
      expect(within(dialog).getByLabelText("Reason")).toBeVisible();
      expect(server.sent(TRIP)).toHaveLength(1);
    });
  });

  describe("who speaks", () => {
    const LEAD = "We could not load its trip.";

    it("two parts side by side both say it, and one press serves both", async () => {
      const server = fakeServer({ [TRIP]: ourFault });
      show(
        <>
          {part(trip, "Card")}
          {part(trip, "Form")}
        </>,
      );
      const card = await screen.findByRole("region", { name: "Card" });
      const form = screen.getByRole("region", { name: "Form" });
      expect(await within(card).findByText(LEAD)).toBeVisible();
      expect(within(form).getByText(LEAD)).toBeVisible();

      const before = server.sent(TRIP).length;
      const answer = held();
      server.now(TRIP, answer.answer);
      await userEvent.click(within(card).getByRole("button", { name: "Try again" }));
      expect(within(form).getByRole("button")).toHaveAttribute("aria-busy", "true");
      answer.settle(ok("to Durban"));
      expect(await screen.findAllByText("to Durban")).toHaveLength(2);
      expect(server.sent(TRIP)).toHaveLength(before + 1);
    });

    it("a whole one speaks for every part of its read, and says loading for them", async () => {
      fakeServer({ [TRIP]: ourFault });
      show(
        <>
          {part(trip, "Line under the heading")}
          <section aria-label="Table">
            <Load of={trip}>{(value) => <p>{value}</p>}</Load>
          </section>
        </>,
      );
      expect(screen.getAllByText("Loading its trip…")).toHaveLength(1);
      const table = screen.getByRole("region", { name: "Table" });
      expect(await within(table).findByText(LEAD)).toBeVisible();
      expect(screen.getAllByText(LEAD)).toHaveLength(1);
    });

    it("of a part inside a part only the inner speaks", async () => {
      fakeServer({ [TRIP]: ourFault });
      show(
        <Load of={trip} beside quietWhileLoading>
          {() => part(trip, "Inner")}
        </Load>,
      );
      expect(screen.getAllByText("Loading its trip…")).toHaveLength(1);
      const inner = screen.getByRole("region", { name: "Inner" });
      expect(await within(inner).findByText(LEAD)).toBeVisible();
      expect(screen.getAllByText(LEAD)).toHaveLength(1);
    });

    it("the next one says it when the speaker leaves the page", async () => {
      fakeServer({ [TRIP]: ourFault });
      const outer = part(trip, "Line");
      const { turnTo } = show(
        <>
          {outer}
          <Load of={trip}>{(value) => <p>{value}</p>}</Load>
        </>,
      );
      await screen.findByText(LEAD);
      expect(screen.getByRole("region", { name: "Line" })).toHaveTextContent(/^nothing yet$/);
      turnTo(
        <>
          {outer}
          {null}
        </>,
      );
      expect(within(screen.getByRole("region", { name: "Line" })).getByText(LEAD)).toBeVisible();
    });

    it("quiet while loading leaves out only that", async () => {
      fakeServer({ [TRIP]: ourFault });
      show(
        <Load of={trip} beside quietWhileLoading>
          {() => <p>the form</p>}
        </Load>,
      );
      expect(screen.getByText("the form")).toBeVisible();
      expect(screen.queryByText("Loading its trip…")).toBeNull();
      expect(await screen.findByText(LEAD)).toBeVisible();
    });
  });

  it("another record starts a new page, and a part keeps its focus and typed words", async () => {
    fakeServer({
      [TRUCK]: ok({ name: "SBX-H01" }),
      "GET /api/trucks/2": ok({ name: "SBX-H02" }),
      "GET /api/due?of=1": ok("one due"),
      "GET /api/due?of=2": ok("two due"),
    });
    const due = (id: string) => (
      <Load of={read("the due inspections", `due?of=${id}`)} beside>
        {(value) => (
          <>
            <p>{value ?? "not read"}</p>
            <input aria-label="Description" />
          </>
        )}
      </Load>
    );
    const page = (id: string) => (
      <>
        {truckPage(undefined, id)}
        {due(id)}
      </>
    );
    const { turnTo } = show(page("2"));
    await screen.findByText("two due");
    turnTo(page("1"));
    await screen.findByText("one due");
    await userEvent.type(await screen.findByLabelText("Note"), "for H01");
    await userEvent.type(screen.getByLabelText("Description"), "long haul");
    turnTo(page("2"));
    await screen.findByText("two due");
    expect(screen.getByLabelText("Description")).toHaveValue("long haul");
    expect(screen.getByLabelText("Description")).toHaveFocus();
    expect(screen.getByRole("heading", { name: "SBX-H02" })).toBeVisible();
    expect(screen.getByLabelText("Note")).toHaveValue("");
  });

  it("a part says nothing about its new question before that has failed too", async () => {
    const answer = held();
    const server = fakeServer({ [TRIP]: ourFault, [COLOURS]: [ourFault, answer.answer] });
    const { turnTo } = show(part(trip));
    await screen.findByText("We could not load its trip.");
    turnTo(part(colours));
    await waitFor(() => expect(server.sent(COLOURS)).toHaveLength(2));
    expect(screen.getByText("Loading the colours of the tyres…")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
    answer.settle(ok("red"));
    expect(await screen.findByText("red")).toBeVisible();
  });

  it("the body gets when the data was read and whether it is asked now", async () => {
    const seen: (Reading | undefined)[] = [];
    const server = fakeServer({ [TRIP]: ok("to Durban") });
    const { client } = show(
      <Load of={trip} beside>
        {(value, reading, ...more: unknown[]) => {
          seen.push(reading);
          expect(more).toEqual([]);
          return <p>{value ?? "nothing yet"}</p>;
        }}
      </Load>,
    );
    await screen.findByText("to Durban");
    expect(seen[0]).toEqual({ readAt: null, asking: true, failed: false });
    expect(seen.at(-1)).toEqual({ readAt: JUST_READ.getTime(), asking: false, failed: false });
    server.now(TRIP, ourFault);
    await refreshed(client);
    await screen.findByRole("alert");
    expect(seen).toContainEqual({ readAt: JUST_READ.getTime(), asking: true, failed: false });
    expect(seen.at(-1)).toEqual({ readAt: JUST_READ.getTime(), asking: false, failed: false });
  });
});

it.each([[[]], [null], [0], [""]])("an empty answer is a value: %j", async (empty) => {
  fakeServer({ [TRIP]: ok(empty) });
  renderWithActor(
    <Load of={trip as Loadable<unknown>}>
      {(value) => <p>{`It is ${JSON.stringify(value)}`}</p>}
    </Load>,
  );
  expect(await screen.findByText(`It is ${JSON.stringify(empty)}`)).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("throws outside PageReads", async () => {
  fakeServer({ [TRIP]: ok("to Durban") });
  const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const { render } = await import("@testing-library/react");
  const { QueryClientProvider } = await import("@tanstack/react-query");
  expect(() =>
    render(
      <QueryClientProvider client={officeQueryClient()}>
        <MemoryRouter>
          <Load of={trip}>{(value) => <p>{value}</p>}</Load>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  ).toThrow("Load needs PageReads around it");
  quiet.mockRestore();
});
