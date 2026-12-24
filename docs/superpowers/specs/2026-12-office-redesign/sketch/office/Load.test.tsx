import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode, useEffect, useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { apiGet } from "@web/api/client";
import { respond } from "@web/test/fixtures";
import {
  dropped,
  held,
  officeClient,
  ok,
  refuse,
  server,
  signal,
} from "../testServer";
import { Load, type Loadable } from "./index";

const TRUCK = "GET /api/trucks/1";
const CONDITION = "GET /api/condition";
const TRIP = "GET /api/trip";

const truck = (id: string): Loadable<{ name: string }> => ({
  what: "this truck",
  queryKey: ["truck", id],
  queryFn: () => apiGet(`/api/trucks/${id}`),
});
const condition: Loadable<string[]> = {
  what: "its condition",
  queryKey: ["condition"],
  queryFn: () => apiGet("/api/condition"),
};
const trip: Loadable<string[]> = {
  what: "its trip",
  queryKey: ["trip"],
  queryFn: () => apiGet("/api/trip"),
};

function Note() {
  const [text, setText] = useState("");
  return (
    <label>
      Note
      <input value={text} onChange={(e) => setText(e.target.value)} />
    </label>
  );
}

const truckPage = (id = "1") => (
  <Load of={truck(id)}>
    {(value) => (
      <>
        <h1>{value.name}</h1>
        <Note />
      </>
    )}
  </Load>
);

const wholePage = (
  <Load of={truck("1")}>
    {(value) => (
      <>
        <h1>{value.name}</h1>
        <Load of={condition} beside>
          {(colours) => (
            <p>{colours === null ? "no colours" : colours.join(" ")}</p>
          )}
        </Load>
        <Load of={trip}>
          {(drivers) => <p>{drivers[0] ?? "No trip is open."}</p>}
        </Load>
      </>
    )}
  </Load>
);

function show(ui: ReactNode) {
  const client = officeClient();
  const wrapped = (inside: ReactNode) => (
    <StrictMode>
      <QueryClientProvider client={client}>{inside}</QueryClientProvider>
    </StrictMode>
  );
  const view = render(wrapped(ui));
  return {
    client,
    turnTo: (next: ReactNode) => view.rerender(wrapped(next)),
    close: view.unmount,
  };
}

const refresh = (client: QueryClient) => act(() => client.invalidateQueries());

afterEach(() => {
  vi.useRealTimers();
  signal(true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Load", () => {
  it("a failed refresh keeps the page and what was typed, under one notice", async () => {
    const office = server({ [TRUCK]: ok({ name: "SBX-H01" }) });
    const { client } = show(truckPage());
    await userEvent.type(
      await screen.findByLabelText("Note"),
      "flat on the left",
    );

    office.now(TRUCK, dropped);
    await refresh(client);

    const notice = await screen.findByRole("alert");
    expect(notice).toHaveTextContent("We could not check this truck.");
    expect(notice).toHaveTextContent("What you see may be out of date.");
    expect(screen.getByRole("heading", { name: "SBX-H01" })).toBeVisible();
    expect(screen.getByLabelText("Note")).toHaveValue("flat on the left");

    office.now(TRUCK, ok({ name: "SBX-H01" }));
    await userEvent.click(
      within(notice).getByRole("button", { name: "Check again" }),
    );
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.getByLabelText("Note")).toHaveValue("flat on the left");
  });

  describe("a 404 and a 403 replace the page and are asked once", () => {
    it.each([
      [404, "not_found", "We could not find this truck."],
      [400, "bad_request", "We could not find this truck."],
      [403, "forbidden", "You do not have permission to see this truck."],
    ])("%i", async (status, code, words) => {
      const office = server({ [TRUCK]: ok({ name: "SBX-H01" }) });
      const { client } = show(truckPage());
      await screen.findByRole("heading", { name: "SBX-H01" });

      office.now(TRUCK, refuse(status, code));
      await refresh(client);

      expect(await screen.findByRole("alert")).toHaveTextContent(words);
      expect(screen.queryByRole("heading")).toBeNull();
      expect(screen.queryByLabelText("Note")).toBeNull();
      expect(screen.queryByRole("button")).toBeNull();
      // The first read, and the refresh.
      expect(office.times(TRUCK)).toBe(2);
    });
  });

  it("three failed reads on one page give one notice, not three", async () => {
    const office = server({
      [TRUCK]: ok({ name: "SBX-H01" }),
      [CONDITION]: ok(["red"]),
      [TRIP]: ok(["Sipho"]),
    });
    const { client } = show(wholePage);
    await screen.findByText("red");
    await screen.findByText("Sipho");

    for (const line of [TRUCK, CONDITION, TRIP]) office.now(line, dropped);
    await refresh(client);

    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "We could not check this truck, its condition and its trip.",
      ),
    );
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByText("red")).toBeVisible();
    expect(screen.getByText("Sipho")).toBeVisible();

    const before = office.times(TRIP);
    for (const line of [TRUCK, CONDITION, TRIP])
      office.now(line, ok(["fresh"]));
    await userEvent.click(screen.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(office.times(TRIP)).toBe(before + 1);
  });

  it("a part that never loaded says so in its own place, and the notice names it", async () => {
    server({
      [TRUCK]: ok({ name: "SBX-H01" }),
      [CONDITION]: ok(["red"]),
      [TRIP]: dropped,
    });
    show(wholePage);

    expect(
      await screen.findByText("We could not load its trip.", { selector: "p" }),
    ).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load its trip.",
    );
    expect(screen.queryByText("No trip is open.")).toBeNull();
    expect(screen.getByText("red")).toBeVisible();
  });

  it("a part that is not allowed says so in its own place and leaves the rest", async () => {
    const office = server({
      [TRUCK]: ok({ name: "SBX-H01" }),
      [CONDITION]: ok(["red"]),
      [TRIP]: refuse(403, "forbidden"),
    });
    const { client } = show(wholePage);
    expect(
      await screen.findByText("You do not have permission to see its trip."),
    ).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();

    // Beside: the wheels stay, and what they were coloured by goes.
    office.now(CONDITION, refuse(403, "forbidden"));
    await refresh(client);
    expect(
      await screen.findByText(
        "You do not have permission to see its condition.",
      ),
    ).toBeVisible();
    expect(screen.getByText("no colours")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("another record starts a fresh page", async () => {
    server({
      [TRUCK]: ok({ name: "SBX-H01" }),
      "GET /api/trucks/2": ok({ name: "SBX-H02" }),
    });
    const { turnTo } = show(truckPage("2"));
    await screen.findByRole("heading", { name: "SBX-H02" });
    turnTo(truckPage("1"));
    await userEvent.type(await screen.findByLabelText("Note"), "for H01");

    // Truck 2 is already held, so nothing but the record tells the pages apart.
    turnTo(truckPage("2"));
    expect(screen.getByRole("heading", { name: "SBX-H02" })).toBeVisible();
    expect(screen.getByLabelText("Note")).toHaveValue("");
  });

  it("beside draws its children at once with null and does not remount them when the value lands", async () => {
    const answer = held();
    server({ [CONDITION]: answer.reply });
    let mounts = 0;
    function Wheels({ colours }: { colours: string[] | null }) {
      useEffect(() => {
        mounts += 1;
      }, []);
      return (
        <>
          <p>{colours === null ? "no colours" : colours.join(" ")}</p>
          <Note />
        </>
      );
    }
    show(
      <Load of={condition} beside>
        {(colours) => <Wheels colours={colours} />}
      </Load>,
    );
    expect(screen.getByText("no colours")).toBeVisible();
    await userEvent.type(screen.getByLabelText("Note"), "typed early");
    const before = mounts;

    answer.settle(respond(200, ["red"]));
    expect(await screen.findByText("red")).toBeVisible();
    expect(screen.getByLabelText("Note")).toHaveValue("typed early");
    expect(mounts).toBe(before);
  });

  describe("an empty list is a value and not a failure", () => {
    it.each([[[]], [null], [0]])("%j", async (empty) => {
      server({ [TRIP]: ok(empty) });
      show(
        <Load of={trip}>
          {(value) => <p>{`The answer is ${JSON.stringify(value)}`}</p>}
        </Load>,
      );
      expect(
        await screen.findByText(`The answer is ${JSON.stringify(empty)}`),
      ).toBeVisible();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByRole("status")).toBeNull();
    });
  });

  describe("the client's own retry rule asks again for a 500 or no reply and never for a 4xx", () => {
    it.each([
      ["a 500", refuse(500, "internal"), 4],
      ["no reply", dropped, 4],
      [
        "a page from in front of the server",
        () => new Response("<h1>Bad gateway</h1>", { status: 502 }),
        4,
      ],
      ["a 400", refuse(400, "bad_request"), 1],
      ["a 401", () => new Response(null, { status: 401 }), 1],
      ["a 403", refuse(403, "forbidden"), 1],
      ["a 404", refuse(404, "not_found"), 1],
      ["a 409", refuse(409, "conflict"), 1],
      ["a 422", refuse(422, "invalid_submission"), 1],
      ["a 429", refuse(429, "rate_limited"), 1],
      ["a sign-in service that is down", refuse(503, "auth_unavailable"), 1],
    ])("%s", async (_, reply, times) => {
      const office = server({ [TRUCK]: reply });
      show(truckPage());
      await screen.findByRole("alert");
      expect(office.times(TRUCK)).toBe(times);
    });
  });

  it("Try again stays in place, with the focus, while the first load is asked again", async () => {
    const office = server({ [TRUCK]: dropped });
    show(truckPage());
    const button = await screen.findByRole("button", { name: "Try again" });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "We could not load this truck.",
    );

    const answer = held();
    office.now(TRUCK, answer.reply);
    await userEvent.click(button);
    expect(button).toBeInTheDocument();
    expect(button).toHaveFocus();
    expect(button).toHaveAttribute("aria-disabled", "true");

    answer.settle(respond(200, { name: "SBX-H01" }));
    expect(
      await screen.findByRole("heading", { name: "SBX-H01" }),
    ).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a first load with no signal says so and loads when it is back", async () => {
    const office = server({ [TRUCK]: ok({ name: "SBX-H01" }) });
    // The library follows the signal only once a page is watching it.
    const { turnTo } = show(<p>a page with no read</p>);
    act(() => signal(false));
    turnTo(truckPage());
    expect(
      await screen.findByText(
        "You have no signal. We will load this truck when it is back.",
      ),
    ).toBeVisible();
    expect(office.times(TRUCK)).toBe(0);

    act(() => signal(true));
    expect(
      await screen.findByRole("heading", { name: "SBX-H01" }),
    ).toBeVisible();
  });

  it("a sign-in that has ended keeps the page and says so", async () => {
    const office = server({ [TRUCK]: ok({ name: "SBX-H01" }) });
    const { client } = show(truckPage());
    await screen.findByRole("heading", { name: "SBX-H01" });
    office.now(TRUCK, () => new Response(null, { status: 401 }));
    await refresh(client);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We could not confirm your sign-in, so we could not check this truck.",
    );
    expect(screen.getByRole("heading", { name: "SBX-H01" })).toBeVisible();
  });

  it("a page opened again is asked again only after a minute", async () => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2026-12-22T08:00:00Z"),
    });
    const office = server({ [TRUCK]: ok({ name: "SBX-H01" }) });
    const { turnTo } = show(truckPage());
    await screen.findByRole("heading", { name: "SBX-H01" });

    vi.setSystemTime(new Date("2026-12-22T08:00:59Z"));
    turnTo(<p>elsewhere</p>);
    turnTo(truckPage());
    expect(
      await screen.findByRole("heading", { name: "SBX-H01" }),
    ).toBeVisible();
    expect(office.times(TRUCK)).toBe(1);

    vi.setSystemTime(new Date("2026-12-22T08:01:01Z"));
    turnTo(<p>elsewhere</p>);
    turnTo(truckPage());
    await waitFor(() => expect(office.times(TRUCK)).toBe(2));
  });
});
