import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

import { DispatchForm } from "./DispatchForm";
import type { Tyre } from "../../api/tyres";
import { deferred } from "../../test/deferred";
import {
  registerTyre,
  renderWithActor,
  requestedUrl,
  respond,
  sentBody,
  testQueryClient,
} from "../../test/fixtures";
import { statusLine, statusLines } from "../../test/statusLines";

function tyre(overrides: Partial<Tyre> = {}): Tyre {
  return registerTyre({ state: "REMOVED", ...overrides });
}

const RETREADERS = [{ id: "r1", name: "Retread Co", type: "RETREADER" }];
const BREAKDOWN = [{ id: "b1", name: "Roadside Rescue", type: "BREAKDOWN_SUPPLIER" }];

function stubDepots() {
  vi.mocked(fetch).mockImplementation((input: RequestInfo | URL) => {
    const url = requestedUrl(input);
    if (url.includes("type=RETREADER")) return Promise.resolve(respond(200, RETREADERS));
    if (url.includes("type=BREAKDOWN_SUPPLIER")) return Promise.resolve(respond(200, BREAKDOWN));
    return Promise.resolve(respond(201, {}));
  });
}

function dispatchCallIndex(): number {
  return vi
    .mocked(fetch)
    .mock.calls.findIndex(([input]) => requestedUrl(input) === "/api/tyres/t1/dispatch");
}

function renderForm(t: Tyre = tyre({ id: "t1" }), onSuccess?: (destination: string) => void) {
  return renderWithActor(<DispatchForm tyre={t} onSuccess={onSuccess} />);
}

describe("dispatching a tyre", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    stubDepots();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("offers no depot picker before a destination is picked", () => {
    renderForm();

    expect(screen.queryByRole("combobox", { name: /depot for pos1/i })).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("offers the retreader depots once Retreader is picked", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByRole("radio", { name: "Retreader" }));

    const depotSelect = await screen.findByRole("combobox", { name: /depot for pos1/i });
    expect(await within(depotSelect).findByRole("option", { name: "Retread Co" })).toBeTruthy();
    expect(within(depotSelect).queryByRole("option", { name: "Roadside Rescue" })).toBeNull();
  });

  it("switches to the breakdown-supplier depots when that destination is picked", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByRole("radio", { name: "Breakdown supplier" }));

    const depotSelect = await screen.findByRole("combobox", { name: /depot for pos1/i });
    expect(
      await within(depotSelect).findByRole("option", { name: "Roadside Rescue" }),
    ).toBeTruthy();
  });

  it("clears the picked depot when the destination is switched", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByRole("radio", { name: "Retreader" }));
    const depotSelect = await screen.findByRole("combobox", { name: /depot for pos1/i });
    await user.selectOptions(depotSelect, "r1");
    expect(depotSelect).toHaveValue("r1");

    await user.click(screen.getByRole("radio", { name: "Breakdown supplier" }));

    await within(depotSelect).findByRole("option", { name: "Roadside Rescue" });
    expect(within(depotSelect).queryByRole("option", { name: "Retread Co" })).toBeNull();
    expect(depotSelect).toHaveValue("");
    expect(screen.getByRole("button", { name: /^dispatch$/i })).toBeDisabled();
  });

  it("lets go of a depot that has left the list", async () => {
    const client = testQueryClient();
    renderWithActor(<DispatchForm tyre={tyre({ id: "t1" })} />, { client });
    await userEvent.click(screen.getByRole("radio", { name: "Retreader" }));
    const depot = await screen.findByRole("combobox", { name: /depot for pos1/i });
    await userEvent.selectOptions(
      depot,
      await within(depot).findByRole("option", { name: "Retread Co" }),
    );
    const dispatch = screen.getByRole("button", { name: /^dispatch$/i });
    expect(dispatch).toBeEnabled();
    vi.mocked(fetch).mockImplementation(() => Promise.resolve(respond(200, [])));
    await act(() => client.invalidateQueries());
    await waitFor(() => expect(depot).toHaveValue(""));
    expect(dispatch).toBeDisabled();
    fireEvent.submit(depot.closest("form")!);
    expect(dispatchCallIndex()).toBe(-1);
  });

  it("sends destination and depotId, omitting sentOn when it is left blank", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByRole("radio", { name: "Retreader" }));
    const depotSelect = await screen.findByRole("combobox", { name: /depot for pos1/i });
    await user.selectOptions(depotSelect, "r1");
    await user.click(screen.getByRole("button", { name: /^dispatch$/i }));

    await waitFor(() => expect(dispatchCallIndex()).toBeGreaterThanOrEqual(0));
    expect(sentBody(dispatchCallIndex())).toStrictEqual({
      destination: "AT_RETREADER",
      depotId: "r1",
    });
  });

  it("sends sentOn when a date is entered", async () => {
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByRole("radio", { name: "Breakdown supplier" }));
    const depotSelect = await screen.findByRole("combobox", { name: /depot for pos1/i });
    await user.selectOptions(depotSelect, "b1");
    fireEvent.change(screen.getByLabelText(/sent on/i), { target: { value: "2026-02-01" } });
    await user.click(screen.getByRole("button", { name: /^dispatch$/i }));

    await waitFor(() => expect(dispatchCallIndex()).toBeGreaterThanOrEqual(0));
    expect(sentBody(dispatchCallIndex())).toStrictEqual({
      destination: "AT_BREAKDOWN_SUPPLIER",
      depotId: "b1",
      sentOn: "2026-02-01",
    });
  });

  it("calls onSuccess with the chosen destination once the dispatch is recorded", async () => {
    const onSuccess = vi.fn();
    const user = userEvent.setup();
    renderForm(tyre({ id: "t1" }), onSuccess);

    await user.click(screen.getByRole("radio", { name: "Retreader" }));
    const depotSelect = await screen.findByRole("combobox", { name: /depot for pos1/i });
    await user.selectOptions(depotSelect, "r1");
    await user.click(screen.getByRole("button", { name: /^dispatch$/i }));

    await waitFor(() => expect(onSuccess).toHaveBeenCalledWith("AT_RETREADER"));
  });

  it("names what was sent, not what was picked while it was on its way", async () => {
    const answer = deferred<Response>();
    vi.mocked(fetch).mockImplementation((input: RequestInfo | URL) =>
      requestedUrl(input).endsWith("/dispatch")
        ? answer.promise
        : Promise.resolve(respond(200, RETREADERS)),
    );
    const onSuccess = vi.fn();
    const user = userEvent.setup();
    renderForm(tyre({ id: "t1" }), onSuccess);
    await user.click(screen.getByRole("radio", { name: "Retreader" }));
    const depotSelect = await screen.findByRole("combobox", { name: /depot for pos1/i });
    await user.selectOptions(depotSelect, "r1");
    await user.click(screen.getByRole("button", { name: /^dispatch$/i }));
    await user.click(screen.getByRole("radio", { name: "Breakdown supplier" }));
    answer.resolve(respond(201, {}));

    await waitFor(() => expect(onSuccess).toHaveBeenCalledTimes(1));
    expect(onSuccess).toHaveBeenCalledWith("AT_RETREADER");
  });

  it("says that the depots are loading, in the box they will fill", async () => {
    const inFlight = deferred<Response>();
    vi.mocked(fetch).mockImplementation(() => inFlight.promise);
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByRole("radio", { name: "Retreader" }));

    const depotSelect = await screen.findByRole("combobox", { name: /depot for pos1/i });
    expect(depotSelect).toHaveDisplayValue("Loading…");
    expect(screen.getAllByText(/^Loading/)).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Dispatch" })).toBeDisabled();

    inFlight.resolve(respond(200, RETREADERS));
    await within(depotSelect).findByRole("option", { name: "Retread Co" });
    expect(within(depotSelect).getByRole("option", { name: "Choose…" })).toBeEnabled();
    expect(depotSelect.closest(".tr-input")).not.toBeNull();
  });

  it("says that the depots did not load, beside the box, and fills it on Try again", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(500, { code: "boom", message: "down" }));
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByRole("radio", { name: "Retreader" }));

    expect(await statusLine()).toHaveTextContent("We could not load the depots.");
    const depotSelect = screen.getByRole("combobox", { name: /depot for pos1/i });
    expect(within(depotSelect).getAllByRole("option")).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(await within(depotSelect).findByRole("option", { name: "Retread Co" })).toBeTruthy();
    expect(statusLines()).toEqual([]);
  });

  it("renders TY015's message verbatim when the casing is at its retread cap", async () => {
    vi.mocked(fetch).mockImplementation((input: RequestInfo | URL) => {
      const url = requestedUrl(input);
      if (url.includes("type=RETREADER")) return Promise.resolve(respond(200, RETREADERS));
      return Promise.resolve(
        respond(422, {
          code: "TY015",
          message:
            "this casing has been retreaded 4 time(s), at a cap of 4; at its cap it is a purchase, not a retread candidate",
        }),
      );
    });
    const user = userEvent.setup();
    renderForm();

    await user.click(screen.getByRole("radio", { name: "Retreader" }));
    const depotSelect = await screen.findByRole("combobox", { name: /depot for pos1/i });
    await user.selectOptions(depotSelect, "r1");
    await user.click(screen.getByRole("button", { name: /^dispatch$/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /a purchase, not a retread candidate/i,
    );
  });
});
