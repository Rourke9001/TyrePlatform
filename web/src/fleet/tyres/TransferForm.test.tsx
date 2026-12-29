import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

import { TransferForm } from "./TransferForm";
import { getDevTenantId } from "../../api/devTenant";
import type { Tyre } from "../../api/tyres";
import { deferred } from "../../test/deferred";
import {
  registerTyre,
  renderWithActor,
  requestedUrl,
  respond,
  respondNoContent,
  sentBody,
  testQueryClient,
} from "../../test/fixtures";
import { depotsKey, tyresKey } from "../unit/queryKeys";

function tyre(overrides: Partial<Tyre> = {}): Tyre {
  return registerTyre({ depotId: "d1", depotName: "Johannesburg", ...overrides });
}

const DEPOTS = [
  { id: "d1", name: "Johannesburg", type: "DEPOT" },
  { id: "d2", name: "Durban", type: "DEPOT" },
  { id: "s1", name: "Main Store", type: "STORE" },
  { id: "r1", name: "Retread Co", type: "RETREADER" },
  { id: "b1", name: "Roadside", type: "BREAKDOWN_SUPPLIER" },
];

const TENANT = getDevTenantId() ?? "default";
const TRANSFER_URL = "/api/tyres/t1/transfer";

function stub(
  depots: unknown = DEPOTS,
  transfer: () => Promise<Response> = () => Promise.resolve(respondNoContent()),
) {
  vi.mocked(fetch).mockImplementation((input: RequestInfo | URL) => {
    const url = requestedUrl(input);
    if (url.startsWith("/api/depots")) return Promise.resolve(respond(200, depots));
    if (url === TRANSFER_URL) return transfer();
    return Promise.resolve(respond(404, { code: "not_found", message: "no such endpoint" }));
  });
}

function calls(url: string): number[] {
  return vi
    .mocked(fetch)
    .mock.calls.flatMap(([input], i) => (requestedUrl(input).startsWith(url) ? [i] : []));
}

function renderForm(t: Tyre = tyre(), onSuccess?: (depotName: string) => void) {
  return renderWithActor(<TransferForm tyre={t} onSuccess={onSuccess} />);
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

  it("leaves focus where the user moved it while the transfer was in flight", async () => {
    const inFlight = deferred<Response>();
    stub(DEPOTS, () => inFlight.promise);
    const user = userEvent.setup();
    renderWithActor(
      <>
        <TransferForm tyre={tyre()} />
        <TransferForm tyre={tyre({ id: "t2", displayCode: "POS2" })} />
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

    inFlight.resolve(respondNoContent());
    await waitFor(() =>
      expect(screen.queryByRole("combobox", { name: "Destination for POS1" })).toBeNull(),
    );
    expect(pickerB).toHaveFocus();
  });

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

    inFlight.resolve(respondNoContent());
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(onSuccess).toHaveBeenCalledWith("Main Store");
    expect(calls(TRANSFER_URL)).toHaveLength(1);
  });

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

  it("reads the register again when the transfer is refused", async () => {
    stub(DEPOTS, () =>
      Promise.resolve(respond(422, { code: "TY014", message: "this tyre is already at Durban" })),
    );
    const client = testQueryClient();
    client.setQueryData(tyresKey(TENANT), { tyres: [], codesToMark: 0 });
    const user = userEvent.setup();
    renderWithActor(<TransferForm tyre={tyre()} />, { client });

    const picker = await open(user);
    await offered(picker);
    await user.selectOptions(picker, "d2");
    await user.click(screen.getByRole("button", { name: "Transfer tyre" }));
    await screen.findByRole("alert");

    expect(client.getQueryState(tyresKey(TENANT))?.isInvalidated).toBe(true);
  });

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

  it.each([
    ["a server failure", 500, { code: "boom", message: "down" }],
    ["a lost sign-in", 401, { code: null, message: "" }],
    ["another refusal", 422, { code: "TY013", message: "something else" }],
  ])("leaves the register alone after %s", async (_name, status, body) => {
    stub(DEPOTS, () => Promise.resolve(respond(status, body)));
    const client = testQueryClient();
    client.setQueryData(tyresKey(TENANT), { tyres: [], codesToMark: 0 });
    const user = userEvent.setup();
    renderWithActor(<TransferForm tyre={tyre()} />, { client });

    const picker = await open(user);
    await offered(picker);
    await user.selectOptions(picker, "d2");
    await user.click(screen.getByRole("button", { name: "Transfer tyre" }));
    await screen.findByRole("alert");

    expect(client.getQueryState(tyresKey(TENANT))?.isInvalidated).toBe(false);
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

    inFlight.resolve(respondNoContent());
    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(calls(TRANSFER_URL)).toHaveLength(1);
  });

  it("asks for a destination again when a refetch drops the chosen one", async () => {
    stub();
    const client = testQueryClient();
    const user = userEvent.setup();
    renderWithActor(<TransferForm tyre={tyre()} />, { client });

    const picker = await open(user);
    await offered(picker);
    await user.selectOptions(picker, "d2");
    expect(screen.getByRole("button", { name: "Transfer tyre" })).toBeEnabled();

    act(() => {
      client.setQueryData(
        depotsKey(TENANT),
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

  it("says that the depots did not load, and reads them again on Try again", async () => {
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
    expect(await screen.findByText("We could not load the depots.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));

    const picker = await screen.findByRole("combobox", { name: "Destination for POS1" });
    expect(await offered(picker)).toEqual(["Choose…", "Durban", "Main Store"]);
    expect(calls("/api/depots")).toHaveLength(2);
  });
});

describe("the depots of the forms that are open", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("are said to be loading, and never called none, until they are read", async () => {
    const waiting = deferred<Response>();
    vi.mocked(fetch).mockImplementation(() => waiting.promise);
    const user = userEvent.setup();
    renderForm();
    await user.click(screen.getByRole("button", { name: "Transfer" }));
    expect(await screen.findByText("Loading the depots…")).toBeInTheDocument();
    expect(screen.queryByText("No other depot or store to transfer to.")).toBeNull();
    waiting.resolve(respond(200, DEPOTS));
    expect(
      await screen.findByRole("combobox", { name: "Destination for POS1" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Loading the depots…")).toBeNull();
  });

  it("are said to have failed in each open form, and one press serves both", async () => {
    let failing = true;
    vi.mocked(fetch).mockImplementation(() =>
      Promise.resolve(
        failing ? respond(500, { code: "boom", message: "down" }) : respond(200, DEPOTS),
      ),
    );
    const user = userEvent.setup();
    renderWithActor(
      <>
        <TransferForm tyre={tyre()} />
        <TransferForm tyre={tyre({ id: "t2", displayCode: "POS2" })} />
      </>,
    );
    for (const toggle of screen.getAllByRole("button", { name: "Transfer" })) {
      await user.click(toggle);
    }
    await waitFor(() =>
      expect(screen.getAllByText("We could not load the depots.")).toHaveLength(2),
    );

    failing = false;
    const asked = calls("/api/depots").length;
    await user.click(screen.getAllByRole("button", { name: "Try again" })[1]);
    for (const code of ["POS1", "POS2"]) {
      expect(
        await screen.findByRole("combobox", { name: `Destination for ${code}` }),
      ).toBeInTheDocument();
    }
    expect(calls("/api/depots")).toHaveLength(asked + 1);
  });

  it("stay, with what was chosen and typed, through a refresh that fails", async () => {
    vi.useFakeTimers({ now: new Date("2026-11-25T10:00:00Z"), toFake: ["Date"] });
    try {
      stub();
      const client = testQueryClient();
      const user = userEvent.setup();
      renderWithActor(<TransferForm tyre={tyre()} />, { client });
      const picker = await open(user);
      await user.selectOptions(picker, "d2");
      fireEvent.change(screen.getByLabelText("Occurred on"), { target: { value: "2026-11-20" } });
      const why = screen.getByRole("textbox", { name: "Why it is recorded late" });
      await user.type(why, "yard book");

      vi.mocked(fetch).mockImplementation(() =>
        Promise.resolve(respond(500, { code: "boom", message: "down" })),
      );
      await act(() => client.refetchQueries());
      expect(await screen.findByText("We could not check the depots.")).toBeInTheDocument();
      expect(picker).toHaveValue("d2");
      expect(why).toHaveValue("yard book");
      expect(why).toHaveFocus();
      expect(screen.getByRole("button", { name: "Transfer tyre" })).toBeEnabled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("transferring a tyre for an earlier day", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    vi.useFakeTimers({ now: new Date("2026-11-25T10:00:00Z"), toFake: ["Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("refuses a reason of only spaces for an earlier day, and sends nothing", async () => {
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
  });

  it("sends an earlier day with its reason", async () => {
    stub();
    const user = userEvent.setup();
    renderForm();

    const picker = await open(user);
    await offered(picker);
    await user.selectOptions(picker, "d2");
    fireEvent.change(screen.getByLabelText("Occurred on"), { target: { value: "2026-11-20" } });
    await user.type(screen.getByRole("textbox", { name: "Why it is recorded late" }), "yard book");
    await user.click(screen.getByRole("button", { name: "Transfer tyre" }));
    await waitFor(() => expect(calls(TRANSFER_URL)).toHaveLength(1));
    expect(sentBody(calls(TRANSFER_URL)[0] ?? -1)).toStrictEqual({
      toDepotId: "d2",
      occurredOn: "2026-11-20",
      backdateReason: "yard book",
    });
  });
});
