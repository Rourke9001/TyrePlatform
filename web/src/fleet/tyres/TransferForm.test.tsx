import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

import { TransferForm } from "./TransferForm";
import type { Tyre } from "../../api/tyres";
import {
  renderWithActor,
  requestedUrl,
  respond,
  sentBody,
  testQueryClient,
} from "../../test/fixtures";
import { depotsKey, tyresKey } from "../unit/queryKeys";

function tyre(overrides: Partial<Tyre> = {}): Tyre {
  return {
    id: "t1",
    displayCode: "POS1",
    state: "IN_STOCK",
    status: "OK",
    retreadCount: 0,
    sizeName: "295/80R22.5",
    brandName: "Bridgestone",
    patternName: "R150",
    receivedDate: "2026-01-05",
    awaitingCost: false,
    receiptId: null,
    codePending: false,
    depotId: "d1",
    depotName: "Johannesburg",
    ...overrides,
  };
}

// A deferred whose executor assigns the resolver, released before the test
// ends (docs/lessons.md, 31 Aug 2026).
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const DEPOTS = [
  { id: "d1", name: "Johannesburg", type: "DEPOT" },
  { id: "d2", name: "Durban", type: "DEPOT" },
  { id: "s1", name: "Main Store", type: "STORE" },
  { id: "r1", name: "Retread Co", type: "RETREADER" },
  { id: "b1", name: "Roadside", type: "BREAKDOWN_SUPPLIER" },
];

const TRANSFER_URL = "/api/tyres/t1/transfer";

// Every request is answered here: the depot list, and the transfer with
// whatever the case hands in.
function stub(depots: unknown = DEPOTS, transfer: () => Promise<Response> = noContent) {
  vi.mocked(fetch).mockImplementation((input: RequestInfo | URL) => {
    const url = requestedUrl(input);
    if (url.startsWith("/api/depots")) return Promise.resolve(respond(200, depots));
    if (url === TRANSFER_URL) return transfer();
    return Promise.resolve(respond(404, { code: "not_found", message: "no such endpoint" }));
  });
}

function noContent(): Promise<Response> {
  return Promise.resolve(new Response(null, { status: 204 }));
}

function calls(url: string): number[] {
  return vi
    .mocked(fetch)
    .mock.calls.flatMap(([input], i) => (requestedUrl(input).startsWith(url) ? [i] : []));
}

function renderForm(t: Tyre = tyre(), onSuccess?: (depotName: string) => void) {
  return renderWithActor(<TransferForm tyre={t} tenantKey="tenant-a" onSuccess={onSuccess} />);
}

async function open(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "Transfer" }));
  return screen.findByRole("combobox", { name: "Destination for POS1" });
}

async function offered(picker: HTMLElement): Promise<string[]> {
  await within(picker).findByRole("option", { name: "Choose…" });
  return within(picker)
    .getAllByRole("option")
    .map((o) => o.textContent ?? "");
}

describe("transferring a tyre in stock", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // The register loads no depot list until a transfer is opened.
  it("reads no depots and shows no picker until Transfer is opened", async () => {
    stub();
    const user = userEvent.setup();
    renderForm();

    const toggle = screen.getByRole("button", { name: "Transfer" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("combobox", { name: "Destination for POS1" })).toBeNull();
    expect(calls("/api/depots")).toHaveLength(0);

    await open(user);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
  });

  // The choices are display: active depots and stores other than the tyre's
  // own; app.transfer_tyre decides (docs/lessons.md, 2026-11-05).
  it("offers the other depots and stores, never the tyre's own or a supplier", async () => {
    stub();
    const user = userEvent.setup();
    renderForm();

    expect(await offered(await open(user))).toEqual(["Choose…", "Durban", "Main Store"]);
  });

  it("offers every depot and store to a tyre with no depot on record", async () => {
    stub();
    const user = userEvent.setup();
    renderForm(tyre({ depotId: null, depotName: null }));

    expect(await offered(await open(user))).toEqual([
      "Choose…",
      "Johannesburg",
      "Durban",
      "Main Store",
    ]);
  });

  it("sends the destination and hands its name up once the transfer is recorded", async () => {
    stub();
    const onSuccess = vi.fn();
    const user = userEvent.setup();
    renderForm(tyre(), onSuccess);

    const picker = await open(user);
    await offered(picker);
    await user.selectOptions(picker, "d2");
    await user.click(screen.getByRole("button", { name: "Transfer tyre" }));

    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(onSuccess).toHaveBeenCalledWith("Durban");
    const [post] = calls(TRANSFER_URL);
    expect(post).toBeDefined();
    expect(sentBody(post ?? -1)).toStrictEqual({ toDepotId: "d2" });
  });

  // The form closes under the focused submit button, so focus goes back to
  // the toggle that opened it and a keyboard user keeps their row.
  it("returns focus to Transfer once the transfer is recorded", async () => {
    stub();
    const onSuccess = vi.fn();
    const user = userEvent.setup();
    renderForm(tyre(), onSuccess);

    const picker = await open(user);
    await offered(picker);
    await user.selectOptions(picker, "d2");
    await user.click(screen.getByRole("button", { name: "Transfer tyre" }));

    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("combobox", { name: "Destination for POS1" })).toBeNull();
    expect(screen.getByRole("button", { name: "Transfer" })).toHaveFocus();
  });

  // Focus that has left the form by the time the transfer is recorded stays
  // where the user put it.
  it("leaves focus where the user moved it while the transfer was in flight", async () => {
    const inFlight = deferred<Response>();
    stub(DEPOTS, () => inFlight.promise);
    const user = userEvent.setup();
    renderWithActor(
      <>
        <TransferForm tyre={tyre()} tenantKey="tenant-a" />
        <TransferForm tyre={tyre({ id: "t2", displayCode: "POS2" })} tenantKey="tenant-a" />
      </>,
    );
    const [toggleA, toggleB] = screen.getAllByRole("button", { name: "Transfer" });
    if (toggleA === undefined || toggleB === undefined) throw new Error("no toggles");

    await user.click(toggleA);
    const pickerA = await screen.findByRole("combobox", { name: "Destination for POS1" });
    await offered(pickerA);
    await user.selectOptions(pickerA, "d2");
    await user.click(screen.getByRole("button", { name: "Transfer tyre" }));
    await screen.findByRole("button", { name: "Transferring…" });

    await user.click(toggleB);
    const pickerB = await screen.findByRole("combobox", { name: "Destination for POS2" });
    await offered(pickerB);
    pickerB.focus();

    inFlight.resolve(new Response(null, { status: 204 }));
    await waitFor(() =>
      expect(screen.queryByRole("combobox", { name: "Destination for POS1" })).toBeNull(),
    );
    expect(pickerB).toHaveFocus();
  });

  // Closing Transfer abandons the attempt: reopened, the form starts empty
  // and shows no refusal from before.
  it("opens empty after it is closed, with no earlier refusal", async () => {
    stub(DEPOTS, () =>
      Promise.resolve(respond(422, { code: "TY014", message: "this tyre is already at Durban" })),
    );
    const user = userEvent.setup();
    renderForm();

    const picker = await open(user);
    await offered(picker);
    await user.selectOptions(picker, "d2");
    fireEvent.change(screen.getByLabelText("Occurred on"), { target: { value: "2026-11-20" } });
    await user.type(screen.getByRole("textbox", { name: "Why it is recorded late" }), "yard book");
    await user.click(screen.getByRole("button", { name: "Transfer tyre" }));
    expect((await screen.findByRole("alert")).textContent).toBe("this tyre is already at Durban");

    await user.click(screen.getByRole("button", { name: "Transfer" }));
    const reopened = await open(user);
    await offered(reopened);
    expect(reopened).toHaveValue("");
    expect(screen.getByLabelText("Occurred on")).not.toHaveValue("2026-11-20");
    expect(screen.queryByRole("textbox", { name: "Why it is recorded late" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Transfer tyre" })).toBeDisabled();
  });

  // Closing while a transfer is in flight keeps the guard: reopened, the
  // form cannot send a second event before the first is answered (rule 3).
  it("sends once when closed and reopened while a transfer is in flight", async () => {
    const inFlight = deferred<Response>();
    stub(DEPOTS, () => inFlight.promise);
    const onSuccess = vi.fn();
    const user = userEvent.setup();
    renderForm(tyre(), onSuccess);

    const picker = await open(user);
    await offered(picker);
    await user.selectOptions(picker, "s1");
    await user.click(screen.getByRole("button", { name: "Transfer tyre" }));
    await screen.findByRole("button", { name: "Transferring…" });

    await user.click(screen.getByRole("button", { name: "Transfer" }));
    const reopened = await open(user);
    await offered(reopened);
    await user.selectOptions(reopened, "d2");
    const pending = screen.getByRole("button", { name: "Transferring…" });
    expect(pending).toBeDisabled();
    const form = pending.closest("form");
    if (form === null) throw new Error("no transfer form");
    fireEvent.submit(form);

    inFlight.resolve(new Response(null, { status: 204 }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(onSuccess).toHaveBeenCalledWith("Main Store");
    expect(calls(TRANSFER_URL)).toHaveLength(1);
  });

  // A refusal that answers an attempt closed while in flight belongs to that
  // attempt, not to the form reopened since.
  it("shows no refusal for an attempt closed while it was in flight", async () => {
    const inFlight = deferred<Response>();
    stub(DEPOTS, () => inFlight.promise);
    const user = userEvent.setup();
    renderForm();

    const picker = await open(user);
    await offered(picker);
    await user.selectOptions(picker, "s1");
    await user.click(screen.getByRole("button", { name: "Transfer tyre" }));
    await screen.findByRole("button", { name: "Transferring…" });
    await user.click(screen.getByRole("button", { name: "Transfer" }));

    inFlight.resolve(
      respond(422, { code: "TY014", message: "this tyre is already at Main Store" }),
    );
    const reopened = await open(user);
    await offered(reopened);
    await screen.findByRole("button", { name: "Transfer tyre" });
    await user.selectOptions(reopened, "d2");

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Transfer tyre" })).toBeEnabled();
  });

  // A refusal such as "already at X" says the row is stale, so the register
  // is read again and its Location catches up with the refusal's words.
  it("reads the register again when the transfer is refused", async () => {
    stub(DEPOTS, () =>
      Promise.resolve(respond(422, { code: "TY014", message: "this tyre is already at Durban" })),
    );
    const client = testQueryClient();
    client.setQueryData(tyresKey("tenant-a"), { tyres: [], codesToMark: 0 });
    const user = userEvent.setup();
    renderWithActor(<TransferForm tyre={tyre()} tenantKey="tenant-a" />, { client });

    const picker = await open(user);
    await offered(picker);
    await user.selectOptions(picker, "d2");
    await user.click(screen.getByRole("button", { name: "Transfer tyre" }));
    await screen.findByRole("alert");

    expect(client.getQueryState(tyresKey("tenant-a"))?.isInvalidated).toBe(true);
  });

  // A depot retired since the picker loaded is refused TY014; the depots are
  // read again so the picker stops offering it.
  it("reads the depots again when the chosen one is refused", async () => {
    let retired = false;
    vi.mocked(fetch).mockImplementation((input: RequestInfo | URL) => {
      const url = requestedUrl(input);
      if (url.startsWith("/api/depots")) {
        return Promise.resolve(
          respond(
            200,
            DEPOTS.filter((d) => !retired || d.id !== "d2"),
          ),
        );
      }
      retired = true;
      return Promise.resolve(
        respond(422, { code: "TY014", message: "Durban is not an active depot or store" }),
      );
    });
    const user = userEvent.setup();
    renderForm();

    const picker = await open(user);
    await offered(picker);
    await user.selectOptions(picker, "d2");
    await user.click(screen.getByRole("button", { name: "Transfer tyre" }));
    await screen.findByRole("alert");

    await waitFor(() =>
      expect(within(picker).queryByRole("option", { name: "Durban" })).toBeNull(),
    );
    expect(picker).toHaveValue("");
    expect(screen.getByRole("button", { name: "Transfer tyre" })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("Durban is not an active depot or store");
    expect(calls("/api/depots")).toHaveLength(2);
  });

  // A refetch can leave no choice at all; the refusal that explains why
  // stays beside the note that says so.
  it("keeps the refusal when a refetch leaves no destination to choose", async () => {
    let retired = false;
    vi.mocked(fetch).mockImplementation((input: RequestInfo | URL) => {
      if (requestedUrl(input).startsWith("/api/depots")) {
        return Promise.resolve(respond(200, retired ? DEPOTS.slice(0, 1) : DEPOTS));
      }
      retired = true;
      return Promise.resolve(
        respond(422, { code: "TY014", message: "Durban is not an active depot or store" }),
      );
    });
    const user = userEvent.setup();
    renderForm();

    const picker = await open(user);
    await offered(picker);
    await user.selectOptions(picker, "d2");
    await user.click(screen.getByRole("button", { name: "Transfer tyre" }));

    expect(await screen.findByRole("status")).toHaveTextContent(
      "No other depot or store to transfer to.",
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Durban is not an active depot or store");
  });

  // Only a stale-row refusal reads the register again: an outage or a lost
  // sign-in says nothing about the row, and a refetch that fails too would
  // swap the table for its error banner.
  it.each([
    ["a server failure", 500, { code: "boom", message: "down" }],
    ["a lost sign-in", 401, { code: null, message: "" }],
    ["another refusal", 422, { code: "TY013", message: "something else" }],
  ])("leaves the register alone after %s", async (_name, status, body) => {
    stub(DEPOTS, () => Promise.resolve(respond(status, body)));
    const client = testQueryClient();
    client.setQueryData(tyresKey("tenant-a"), { tyres: [], codesToMark: 0 });
    const user = userEvent.setup();
    renderWithActor(<TransferForm tyre={tyre()} tenantKey="tenant-a" />, { client });

    const picker = await open(user);
    await offered(picker);
    await user.selectOptions(picker, "d2");
    await user.click(screen.getByRole("button", { name: "Transfer tyre" }));
    await screen.findByRole("alert");

    expect(client.getQueryState(tyresKey("tenant-a"))?.isInvalidated).toBe(false);
  });

  it("shows the server's refusal in its words, and the general sentence for an unknown one", async () => {
    let answer = respond(422, { code: "TY014", message: "this tyre is already at Durban" });
    stub(DEPOTS, () => Promise.resolve(answer));
    const user = userEvent.setup();
    renderForm();

    const picker = await open(user);
    await offered(picker);
    await user.selectOptions(picker, "d2");
    await user.click(screen.getByRole("button", { name: "Transfer tyre" }));
    expect((await screen.findByRole("alert")).textContent).toBe("this tyre is already at Durban");

    answer = respond(500, { code: "boom", message: "unrecognised" });
    await user.click(screen.getByRole("button", { name: "Transfer tyre" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(/could not be transferred/i),
    );
    expect(screen.getByRole("alert")).not.toHaveTextContent(/unrecognised/i);
  });

  it("says there is nowhere to go when the fleet has no other depot or store", async () => {
    stub([
      { id: "d1", name: "Johannesburg", type: "DEPOT" },
      { id: "r1", name: "Retread Co", type: "RETREADER" },
    ]);
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByRole("button", { name: "Transfer" }));

    expect(await screen.findByRole("status")).toHaveTextContent(
      "No other depot or store to transfer to.",
    );
    expect(screen.queryByRole("button", { name: "Transfer tyre" })).toBeNull();
  });

  // A double click or a second submit while the first is in flight sends
  // one request: a transfer is an event, written once (rule 3).
  it("sends once while a transfer is in flight", async () => {
    const inFlight = deferred<Response>();
    stub(DEPOTS, () => inFlight.promise);
    const onSuccess = vi.fn();
    const user = userEvent.setup();
    renderForm(tyre(), onSuccess);

    const picker = await open(user);
    await offered(picker);
    await user.selectOptions(picker, "s1");
    await user.click(screen.getByRole("button", { name: "Transfer tyre" }));

    const pending = await screen.findByRole("button", { name: "Transferring…" });
    expect(pending).toBeDisabled();
    const form = pending.closest("form");
    if (form === null) throw new Error("no transfer form");
    fireEvent.submit(form);

    inFlight.resolve(new Response(null, { status: 204 }));
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(calls(TRANSFER_URL)).toHaveLength(1);
  });

  // A refetch can drop the chosen depot (retired, or the tyre moved there):
  // the picker asks again rather than holding an id it does not offer.
  it("asks for a destination again when a refetch drops the chosen one", async () => {
    stub();
    const client = testQueryClient();
    const user = userEvent.setup();
    renderWithActor(<TransferForm tyre={tyre()} tenantKey="tenant-a" />, { client });

    const picker = await open(user);
    await offered(picker);
    await user.selectOptions(picker, "d2");
    expect(screen.getByRole("button", { name: "Transfer tyre" })).toBeEnabled();

    act(() => {
      client.setQueryData(
        depotsKey("tenant-a"),
        DEPOTS.filter((d) => d.id !== "d2"),
      );
    });

    await waitFor(() =>
      expect(within(picker).queryByRole("option", { name: "Durban" })).toBeNull(),
    );
    expect(picker).toHaveValue("");
    expect(screen.getByRole("button", { name: "Transfer tyre" })).toBeDisabled();
    expect(calls(TRANSFER_URL)).toHaveLength(0);
  });

  it("offers a retry when the depots do not load, and reads them again", async () => {
    let failed = false;
    vi.mocked(fetch).mockImplementation((input: RequestInfo | URL) => {
      if (requestedUrl(input).startsWith("/api/depots") && !failed) {
        failed = true;
        return Promise.resolve(respond(500, { code: "boom", message: "down" }));
      }
      return Promise.resolve(respond(200, DEPOTS));
    });
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByRole("button", { name: "Transfer" }));
    expect(await screen.findByText("Depots didn't load")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));

    const picker = await screen.findByRole("combobox", { name: "Destination for POS1" });
    expect(await offered(picker)).toEqual(["Choose…", "Durban", "Main Store"]);
    expect(calls("/api/depots")).toHaveLength(2);
  });
});

// FR-FIT-016 as amended (U253): today stays one click; an earlier day says
// why, and a reason of only spaces is no reason.
describe("transferring a tyre for an earlier day", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    vi.useFakeTimers({ now: new Date("2026-11-25T10:00:00Z"), toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("asks why for an earlier day and sends the day with the reason", async () => {
    stub();
    const user = userEvent.setup();
    renderForm();

    const picker = await open(user);
    await offered(picker);
    await user.selectOptions(picker, "d2");
    fireEvent.change(screen.getByLabelText("Occurred on"), { target: { value: "2026-11-20" } });
    const why = screen.getByRole("textbox", { name: "Why it is recorded late" });
    await user.type(why, "  ");
    await user.click(screen.getByRole("button", { name: "Transfer tyre" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Say why this movement is recorded for an earlier day.",
    );
    expect(calls(TRANSFER_URL)).toHaveLength(0);

    await user.clear(why);
    await user.type(why, "yard book");
    await user.click(screen.getByRole("button", { name: "Transfer tyre" }));
    await waitFor(() => expect(calls(TRANSFER_URL)).toHaveLength(1));
    expect(sentBody(calls(TRANSFER_URL)[0] ?? -1)).toStrictEqual({
      toDepotId: "d2",
      occurredOn: "2026-11-20",
      backdateReason: "yard book",
    });
  });
});
