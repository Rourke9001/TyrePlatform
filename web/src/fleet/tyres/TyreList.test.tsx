import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

import { TyreList } from "./TyreList";
import type { Money } from "../../api/money";
import type { Tyre } from "../../api/tyres";
import {
  registerTyre,
  renderWithActor,
  requestedUrl,
  respond,
  respondNoContent,
  sentBody,
} from "../../test/fixtures";

function renderScreen(capabilities: string[] = ["ManageAssets"]) {
  return renderWithActor(<TyreList />, { capabilities, withRouter: true });
}

function cellUnder(row: HTMLTableRowElement, header: string): HTMLElement {
  const column = screen.getAllByRole("columnheader").findIndex((h) => h.textContent === header);
  if (column < 0) throw new Error(`no ${header} column`);
  return row.cells[column];
}

function rowOf(code: string): HTMLTableRowElement {
  const row = screen.getByRole("rowheader", { name: code }).closest("tr");
  if (row === null) throw new Error(`no row for ${code}`);
  return row;
}

describe("the tyre register", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("lists tyres in natural display-code order regardless of server order", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, {
        tyres: [
          registerTyre({ id: "t10", displayCode: "POS10" }),
          registerTyre({ id: "t2", displayCode: "POS2" }),
        ],
      }),
    );

    renderScreen();

    const rowHeaders = await screen.findAllByRole("rowheader");
    expect(rowHeaders.map((el) => el.textContent)).toEqual(["POS2", "POS10"]);
  });

  it("formats money in the tenant's currency under a cost per mm column", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, {
        moneyVisible: true,
        tyres: [
          registerTyre({
            id: "t1",
            purchasePrice: "4319.91" as Money,
            randPerMm: "205.7100" as Money,
            casingValue: "1837.50" as Money,
          }),
        ],
      }),
    );

    renderScreen();

    expect(await screen.findByRole("cell", { name: "R4,319.91 actual cost" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "R205.7100 actual cost" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "R1,837.50 actual cost" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Cost per mm" })).toBeInTheDocument();
  });

  it("filters to the awaiting-cost backlog when the toggle is switched on", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(200, { tyres: [registerTyre({ id: "t1" })] }))
      .mockResolvedValueOnce(
        respond(200, { tyres: [registerTyre({ id: "t1", awaitingCost: true })] }),
      );

    renderScreen();
    await screen.findAllByRole("rowheader");

    await userEvent.click(screen.getByRole("checkbox", { name: /awaiting cost only/i }));
    await screen.findAllByRole("rowheader");

    expect(vi.mocked(fetch).mock.calls[1][0]).toBe("/api/tyres?awaitingCost=true");
  });

  it("shows every match for a code+date lookup and the resolve-by-eye note when more than one carried it", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(200, { tyres: [registerTyre({ id: "t1" })] }))
      .mockResolvedValueOnce(
        respond(200, {
          tyres: [
            registerTyre({ id: "dup-a", displayCode: "DUP1" }),
            registerTyre({ id: "dup-b", displayCode: "DUP1" }),
          ],
        }),
      );

    renderScreen();
    await screen.findAllByRole("rowheader");

    await userEvent.type(screen.getByLabelText(/display code/i), "DUP1");
    fireEvent.change(screen.getByLabelText(/as of date/i), { target: { value: "2026-02-01" } });
    await userEvent.click(screen.getByRole("button", { name: /find tyre/i }));

    const rowHeaders = await screen.findAllByRole("rowheader");
    expect(rowHeaders).toHaveLength(2);
    expect(vi.mocked(fetch).mock.calls[1][0]).toBe("/api/tyres?code=DUP1&on=2026-02-01");
    expect(
      screen.getByText(/two tyres carried code dup1.*resolve by eye.*never guesses/i),
    ).toBeInTheDocument();
  });

  it("does not show the resolve-by-eye note for a lookup with a single match", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(200, { tyres: [registerTyre({ id: "t1" })] }))
      .mockResolvedValueOnce(
        respond(200, { tyres: [registerTyre({ id: "t1", displayCode: "SOLO1" })] }),
      );

    renderScreen();
    await screen.findAllByRole("rowheader");

    await userEvent.type(screen.getByLabelText(/display code/i), "SOLO1");
    fireEvent.change(screen.getByLabelText(/as of date/i), { target: { value: "2026-02-01" } });
    await userEvent.click(screen.getByRole("button", { name: /find tyre/i }));

    await screen.findAllByRole("rowheader");
    expect(screen.queryByText(/resolve by eye/i)).not.toBeInTheDocument();
  });

  it("shows the reason field only for a scrap and the proceeds field only for a sale", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, {
        tyres: [registerTyre({ id: "t1", displayCode: "POS1", disposals: ["SCRAPPED", "SOLD"] })],
      }),
    );
    renderScreen();
    await screen.findAllByRole("rowheader");

    const disposalSelect = screen.getByRole("combobox", { name: /disposal for pos1/i });
    expect(screen.queryByLabelText(/reason for pos1/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/proceeds for pos1/i)).not.toBeInTheDocument();

    await userEvent.selectOptions(disposalSelect, "SCRAPPED");
    expect(screen.getByLabelText(/reason for pos1/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/proceeds for pos1/i)).not.toBeInTheDocument();

    await userEvent.selectOptions(disposalSelect, "SOLD");
    expect(screen.queryByLabelText(/reason for pos1/i)).not.toBeInTheDocument();
    expect(screen.getByLabelText(/proceeds for pos1/i)).toBeInTheDocument();
  });

  it("offers the disposals the register allows, and no other", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, {
        tyres: [registerTyre({ id: "t1", displayCode: "POS1", disposals: ["LOST", "SOLD"] })],
      }),
    );
    renderScreen();
    await screen.findAllByRole("rowheader");

    const disposalSelect = screen.getByRole("combobox", { name: /disposal for pos1/i });
    expect(
      within(disposalSelect)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toStrictEqual(["Choose…", "Sold", "Lost"]);
  });

  it("shows a dash, never a dispose form, for a terminal tyre, while a non-terminal row keeps the form", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, {
        tyres: [
          registerTyre({ id: "t1", displayCode: "POS1", state: "SCRAPPED" }),
          registerTyre({ id: "t2", displayCode: "POS2", state: "IN_STOCK" }),
        ],
      }),
    );
    renderScreen();
    await screen.findAllByRole("rowheader");

    const scrapped = screen.getByRole("rowheader", { name: "POS1" }).closest("tr");
    if (!scrapped) throw new Error("row for POS1 not found");
    expect(cellUnder(scrapped, "Actions").textContent).toBe("—");
    expect(
      within(scrapped).queryByRole("combobox", { name: /disposal for pos1/i }),
    ).not.toBeInTheDocument();
    expect(within(scrapped).queryByRole("button", { name: /^dispose$/i })).not.toBeInTheDocument();

    const active = screen.getByRole("rowheader", { name: "POS2" }).closest("tr");
    if (!active) throw new Error("row for POS2 not found");
    expect(
      within(active).getByRole("combobox", { name: /disposal for pos2/i }),
    ).toBeInTheDocument();
  });

  it("renders the server's own refusal for a disposal it will not allow", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        respond(200, { tyres: [registerTyre({ id: "t1", displayCode: "POS1" })] }),
      )
      .mockResolvedValueOnce(
        respond(422, { code: "TY012", message: "no such tyre in this fleet" }),
      );

    renderScreen();
    await screen.findAllByRole("rowheader");

    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: /disposal for pos1/i }),
      "SCRAPPED",
    );
    await userEvent.type(screen.getByLabelText(/reason for pos1/i), "casing failure");
    await userEvent.click(screen.getByRole("button", { name: /^dispose$/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/no such tyre in this fleet/i);
    expect(vi.mocked(fetch).mock.calls[1][0]).toBe("/api/tyres/t1/dispose");
    expect(sentBody(1)).toStrictEqual({ disposal: "SCRAPPED", reason: "casing failure" });
  });

  it("posts proceeds and no reason when disposing as a sale, then refreshes the register", async () => {
    const removed = { id: "t1", displayCode: "POS1", disposals: ["SOLD" as const] };
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(200, { tyres: [registerTyre(removed)] }))
      .mockResolvedValueOnce(respond(204, undefined))
      .mockResolvedValueOnce(respond(200, { tyres: [registerTyre(removed)] }));

    renderScreen();
    await screen.findAllByRole("rowheader");

    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: /disposal for pos1/i }),
      "SOLD",
    );
    await userEvent.type(screen.getByLabelText(/proceeds for pos1/i), "450.00");
    await userEvent.click(screen.getByRole("button", { name: /^dispose$/i }));

    await waitFor(() => expect(vi.mocked(fetch).mock.calls).toHaveLength(3));
    expect(vi.mocked(fetch).mock.calls[1][0]).toBe("/api/tyres/t1/dispose");
    expect(sentBody(1)).toStrictEqual({ disposal: "SOLD", proceeds: "450.00" });
  });

  it("refuses proceeds the server would round, at the field", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, {
        tyres: [registerTyre({ id: "t1", displayCode: "POS1", disposals: ["SOLD"] })],
      }),
    );
    renderScreen();
    await screen.findAllByRole("rowheader");

    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: /disposal for pos1/i }),
      "SOLD",
    );
    const proceeds = screen.getByLabelText(/proceeds for pos1/i);
    await userEvent.type(proceeds, "450.005");
    await userEvent.click(screen.getByRole("button", { name: /^dispose$/i }));

    expect(proceeds).toBeInvalid();
    expect(proceeds).toHaveAccessibleDescription(/Enter the proceeds as digits/);
    expect(proceeds).toHaveFocus();
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
  });

  it("refuses locally, without sending a request, when proceeds is whitespace only", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, {
        tyres: [registerTyre({ id: "t1", displayCode: "POS1", disposals: ["SOLD"] })],
      }),
    );
    renderScreen();
    await screen.findAllByRole("rowheader");

    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: /disposal for pos1/i }),
      "SOLD",
    );
    await userEvent.type(screen.getByLabelText(/proceeds for pos1/i), "   ");
    await userEvent.click(screen.getByRole("button", { name: /^dispose$/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /proceeds are required before a sale can be recorded/i,
    );
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
  });

  it("falls back to a generic message for a disposal refusal with an unrecognised code", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        respond(200, { tyres: [registerTyre({ id: "t1", displayCode: "POS1" })] }),
      )
      .mockResolvedValueOnce(respond(500, { code: "boom", message: "unrecognised" }));

    renderScreen();
    await screen.findAllByRole("rowheader");

    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: /disposal for pos1/i }),
      "LOST",
    );
    await userEvent.click(screen.getByRole("button", { name: /^dispose$/i }));

    const alert = await screen.findByRole("alert");
    expect(alert).not.toHaveTextContent(/unrecognised/i);
    expect(alert).toHaveTextContent(/could not be disposed/i);
  });

  it("links each code to its tyre's history", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, { tyres: [registerTyre({ id: "t7", displayCode: "POS7" })] }),
    );
    renderScreen();
    await screen.findAllByRole("rowheader");

    expect(within(rowOf("POS7")).getByRole("link", { name: "POS7" })).toHaveAttribute(
      "href",
      "/fleet/tyres/t7/history",
    );
  });

  it("a receipted tyre points to its receipt", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, {
        tyres: [
          registerTyre({ id: "t1", displayCode: "POS1", awaitingCost: true, receiptId: "r1" }),
        ],
      }),
    );
    renderScreen();
    await screen.findAllByRole("rowheader");

    expect(screen.getByRole("link", { name: "Price it on its receipt" })).toHaveAttribute(
      "href",
      "/fleet/tyres/receipts",
    );
    expect(screen.queryByLabelText(/purchase price for pos1/i)).not.toBeInTheDocument();
  });

  it("offers a price input, a cost-source select, and submit for a tyre still awaiting cost", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, {
        tyres: [registerTyre({ id: "t1", displayCode: "POS1", awaitingCost: true })],
      }),
    );
    renderScreen();
    await screen.findAllByRole("rowheader");

    expect(screen.getByLabelText(/purchase price for pos1/i)).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /cost source for pos1/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /set cost/i })).toBeInTheDocument();
  });

  it("offers the cost form when the server hides the money, same as DisposeForm", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, {
        tyres: [registerTyre({ id: "t1", displayCode: "POS1", awaitingCost: true })],
      }),
    );
    renderScreen(["ManageAssets"]);
    await screen.findAllByRole("rowheader");

    expect(screen.getByLabelText(/purchase price for pos1/i)).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /cost source for pos1/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /set cost/i })).toBeInTheDocument();
  });

  it("shows a dash, never a cost form, for a tyre that already has a cost recorded", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, {
        tyres: [registerTyre({ id: "t1", displayCode: "POS1", awaitingCost: false })],
      }),
    );
    renderScreen(["ManageAssets"]);
    await screen.findAllByRole("rowheader");

    const row = screen.getByRole("rowheader", { name: "POS1" }).closest("tr");
    if (!row) throw new Error("row for POS1 not found");
    expect(cellUnder(row, "Set cost").textContent).toBe("—");
    expect(within(row).queryByLabelText(/purchase price for pos1/i)).not.toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: /set cost/i })).not.toBeInTheDocument();
  });

  it("posts the typed price and cost source, then refreshes the register", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        respond(200, {
          tyres: [registerTyre({ id: "t1", displayCode: "POS1", awaitingCost: true })],
        }),
      )
      .mockResolvedValueOnce(respond(204, undefined))
      .mockResolvedValueOnce(
        respond(200, {
          tyres: [registerTyre({ id: "t1", displayCode: "POS1", awaitingCost: false })],
        }),
      );

    renderScreen();
    await screen.findAllByRole("rowheader");

    await userEvent.type(screen.getByLabelText(/purchase price for pos1/i), "925.50");
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: /cost source for pos1/i }),
      "PRICE_LIST_ESTIMATE",
    );
    await userEvent.click(screen.getByRole("button", { name: /set cost/i }));

    await waitFor(() => expect(vi.mocked(fetch).mock.calls).toHaveLength(3));
    expect(vi.mocked(fetch).mock.calls[1][0]).toBe("/api/tyres/t1/cost");
    expect(sentBody(1)).toStrictEqual({ price: "925.50", source: "PRICE_LIST_ESTIMATE" });
  });

  it("falls back to a cost-specific message for a refusal with an unrecognised code", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        respond(200, {
          tyres: [registerTyre({ id: "t1", displayCode: "POS1", awaitingCost: true })],
        }),
      )
      .mockResolvedValueOnce(respond(500, { code: "boom", message: "unrecognised" }));

    renderScreen();
    await screen.findAllByRole("rowheader");

    await userEvent.type(screen.getByLabelText(/purchase price for pos1/i), "500.00");

    await userEvent.selectOptions(screen.getByLabelText(/cost source for pos1/i), "INVOICE");
    await userEvent.click(screen.getByRole("button", { name: /set cost/i }));

    const alert = await screen.findByRole("alert");
    expect(alert).not.toHaveTextContent(/unrecognised/i);
    expect(alert).not.toHaveTextContent(/disposed/i);
    expect(alert).toHaveTextContent(/cost could not be recorded/i);
  });

  it("renders the server's own refusal for a cost it will not record", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        respond(200, {
          tyres: [registerTyre({ id: "t1", displayCode: "POS1", awaitingCost: true })],
        }),
      )
      .mockResolvedValueOnce(
        respond(422, { code: "TY013", message: "this tyre's cost is already recorded" }),
      );

    renderScreen();
    await screen.findAllByRole("rowheader");

    await userEvent.type(screen.getByLabelText(/purchase price for pos1/i), "500.00");

    await userEvent.selectOptions(screen.getByLabelText(/cost source for pos1/i), "INVOICE");
    await userEvent.click(screen.getByRole("button", { name: /set cost/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /this tyre's cost is already recorded/i,
    );
  });

  it("shows no money column when the server hides the money", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, {
        moneyVisible: false,
        tyres: [
          registerTyre({ id: "t1", purchasePrice: null, randPerMm: null, casingValue: null }),
        ],
      }),
    );
    renderScreen();

    await screen.findAllByRole("rowheader");
    for (const name of [/purchase price/i, /cost per mm/i, /casing value/i]) {
      expect(screen.queryByRole("columnheader", { name })).not.toBeInTheDocument();
    }
    expect(screen.queryByText(/not valued/i)).not.toBeInTheDocument();
  });

  it("shows the money columns when the server shows the money", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, { moneyVisible: true, tyres: [registerTyre({ id: "t1" })] }),
    );
    renderScreen(["ManageAssets", "ViewValuation"]);

    await screen.findAllByRole("rowheader");
    expect(screen.getByRole("columnheader", { name: /purchase price/i })).toBeInTheDocument();
    expect(screen.getByText("R1,200.00")).toBeInTheDocument();
  });

  it("links to the receive-tyres screen", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(200, { tyres: [] }));
    renderScreen();

    const link = await screen.findByRole("link", { name: /receive tyres/i });
    expect(link).toHaveAttribute("href", "/fleet/tyres/new");
  });

  it("offers Transfer and Dispose for a tyre IN_STOCK, never dispatch or return", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, { tyres: [registerTyre({ id: "t1", displayCode: "POS1", state: "IN_STOCK" })] }),
    );
    renderScreen();
    await screen.findAllByRole("rowheader");

    expect(screen.getByRole("button", { name: "Transfer" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /disposal for pos1/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /return to stock/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: /destination/i })).not.toBeInTheDocument();
  });

  it("offers return to stock, dispatch and dispose for a REMOVED tyre", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, { tyres: [registerTyre({ id: "t1", displayCode: "POS1", state: "REMOVED" })] }),
    );
    renderScreen();
    await screen.findAllByRole("rowheader");

    expect(screen.getByRole("button", { name: /return to stock/i })).toBeInTheDocument();
    expect(screen.getByRole("radiogroup", { name: /destination/i })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /disposal for pos1/i })).toBeInTheDocument();
  });

  it("offers only return to stock, no dispose control, for a tyre AT_BREAKDOWN_SUPPLIER", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, {
        tyres: [registerTyre({ id: "t1", displayCode: "POS1", state: "AT_BREAKDOWN_SUPPLIER" })],
      }),
    );
    renderScreen();
    await screen.findAllByRole("rowheader");

    expect(screen.getByRole("button", { name: /return to stock/i })).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: /disposal for pos1/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: /destination/i })).not.toBeInTheDocument();
  });

  it("tells the operator to log the return under Retreads for a tyre AT_RETREADER, and offers no form", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, {
        tyres: [registerTyre({ id: "t1", displayCode: "POS1", state: "AT_RETREADER" })],
      }),
    );
    renderScreen();
    await screen.findAllByRole("rowheader");

    expect(
      screen.getByText(/at the retreader.*log the return under retreads/i),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /return to stock/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: /disposal for pos1/i })).not.toBeInTheDocument();
  });

  it("shows a see-the-unit note for a FITTED tyre, and offers no form", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, { tyres: [registerTyre({ id: "t1", displayCode: "POS1", state: "FITTED" })] }),
    );
    renderScreen();
    await screen.findAllByRole("rowheader");

    expect(cellUnder(rowOf("POS1"), "Actions")).toHaveTextContent(/fitted, see the unit/i);
    expect(screen.queryByRole("button", { name: /return to stock/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: /disposal for pos1/i })).not.toBeInTheDocument();
  });

  it("shows the confirmation and swaps the row once a dispatch's refetch reports the new state", async () => {
    let dispatched = false;
    vi.mocked(fetch).mockImplementation((input: RequestInfo | URL) => {
      const url = requestedUrl(input);
      if (url.startsWith("/api/depots")) {
        return Promise.resolve(respond(200, [{ id: "r1", name: "Retread Co", type: "RETREADER" }]));
      }
      if (url === "/api/tyres/t1/dispatch") {
        dispatched = true;
        return Promise.resolve(respond(201, {}));
      }
      return Promise.resolve(
        respond(200, {
          tyres: [
            registerTyre({
              id: "t1",
              displayCode: "POS1",
              state: dispatched ? "AT_RETREADER" : "REMOVED",
            }),
          ],
        }),
      );
    });

    const user = userEvent.setup();
    renderScreen();
    await screen.findAllByRole("rowheader");

    await user.click(screen.getByRole("radio", { name: "Retreader" }));
    const depotSelect = await screen.findByRole("combobox", { name: /depot for pos1/i });
    await user.selectOptions(depotSelect, "r1");
    await user.click(screen.getByRole("button", { name: /^dispatch$/i }));

    expect(await screen.findByRole("status")).toHaveTextContent(
      /tyre pos1 was sent to the retreader/i,
    );
    expect(
      await screen.findByText(/at the retreader.*log the return under retreads/i),
    ).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: /destination/i })).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/tyre pos1 was sent to the retreader/i);
  });

  it("shows the confirmation and swaps the row once a return's refetch reports the new state", async () => {
    let returned = false;
    vi.mocked(fetch).mockImplementation((input: RequestInfo | URL) => {
      const url = requestedUrl(input);
      if (url === "/api/tyres/t1/return") {
        returned = true;
        return Promise.resolve(respondNoContent());
      }
      return Promise.resolve(
        respond(200, {
          tyres: [
            registerTyre({
              id: "t1",
              displayCode: "POS1",
              state: returned ? "IN_STOCK" : "REMOVED",
              awaitingCost: false,
            }),
          ],
        }),
      );
    });

    const user = userEvent.setup();
    renderScreen();
    await screen.findAllByRole("rowheader");

    await user.click(screen.getByRole("button", { name: /return to stock/i }));

    expect(await screen.findByRole("status")).toHaveTextContent(/tyre pos1 was returned to stock/i);
    expect(await screen.findByRole("combobox", { name: /disposal for pos1/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /return to stock/i })).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/tyre pos1 was returned to stock/i);
  });

  it("names where each tyre is held", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, {
        tyres: [
          registerTyre({ id: "a1", displayCode: "A1", depotId: "d1", depotName: "Johannesburg" }),
          registerTyre({
            id: "a2",
            displayCode: "A2",
            state: "AT_RETREADER",
            depotId: "r1",
            depotName: "Retread Co",
          }),
        ],
      }),
    );
    renderScreen();
    await screen.findAllByRole("rowheader");

    expect(cellUnder(rowOf("A1"), "Location")).toHaveTextContent("Johannesburg");
    expect(cellUnder(rowOf("A2"), "Location")).toHaveTextContent("Retread Co");
  });

  it("points a fitted tyre's location to its unit, not to a depot", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, {
        tyres: [
          registerTyre({
            id: "a1",
            displayCode: "A1",
            state: "FITTED",
            depotId: "d1",
            depotName: "Johannesburg",
          }),
        ],
      }),
    );
    renderScreen();
    await screen.findAllByRole("rowheader");

    expect(cellUnder(rowOf("A1"), "Location").textContent).toBe("Fitted, see the unit");
  });

  it("shows a dash for the location of a tyre with no depot, in stock or sold", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, {
        tyres: [
          registerTyre({ id: "a1", displayCode: "A1" }),
          registerTyre({ id: "a2", displayCode: "A2", state: "SOLD" }),
        ],
      }),
    );
    renderScreen();
    await screen.findAllByRole("rowheader");

    expect(cellUnder(rowOf("A1"), "Location").textContent).toBe("—");
    expect(cellUnder(rowOf("A2"), "Location").textContent).toBe("—");
  });

  it("shows the confirmation and moves the location once a transfer's refetch reports it", async () => {
    let transferred = false;
    vi.mocked(fetch).mockImplementation((input: RequestInfo | URL) => {
      const url = requestedUrl(input);
      if (url.startsWith("/api/depots")) {
        return Promise.resolve(
          respond(200, [
            { id: "d1", name: "Johannesburg", type: "DEPOT" },
            { id: "s1", name: "Main Store", type: "STORE" },
          ]),
        );
      }
      if (url === "/api/tyres/t1/transfer") {
        transferred = true;
        return Promise.resolve(respondNoContent());
      }
      return Promise.resolve(
        respond(200, {
          tyres: [
            registerTyre({
              id: "t1",
              displayCode: "POS1",
              depotId: transferred ? "s1" : "d1",
              depotName: transferred ? "Main Store" : "Johannesburg",
            }),
          ],
        }),
      );
    });

    const user = userEvent.setup();
    renderScreen();
    await screen.findAllByRole("rowheader");

    await user.click(within(rowOf("POS1")).getByRole("button", { name: "Transfer" }));
    const picker = await screen.findByRole("combobox", { name: "Destination for POS1" });
    await within(picker).findByRole("option", { name: "Main Store" });
    await user.selectOptions(picker, "s1");
    await user.click(screen.getByRole("button", { name: "Transfer tyre" }));

    expect(await screen.findByRole("status")).toHaveTextContent(
      "Tyre POS1 was transferred to Main Store.",
    );
    await waitFor(() =>
      expect(cellUnder(rowOf("POS1"), "Location")).toHaveTextContent("Main Store"),
    );
    const post = vi
      .mocked(fetch)
      .mock.calls.findIndex(([input]) => requestedUrl(input) === "/api/tyres/t1/transfer");
    expect(sentBody(post)).toStrictEqual({ toDepotId: "s1" });
    expect(screen.getByRole("status")).toHaveTextContent(
      "Tyre POS1 was transferred to Main Store.",
    );
  });

  it("keeps a refusal for a tyre no longer in stock until the form is closed", async () => {
    let refused = false;
    vi.mocked(fetch).mockImplementation((input: RequestInfo | URL) => {
      const url = requestedUrl(input);
      if (url.startsWith("/api/depots")) {
        return Promise.resolve(
          respond(200, [
            { id: "d1", name: "Johannesburg", type: "DEPOT" },
            { id: "s1", name: "Main Store", type: "STORE" },
          ]),
        );
      }
      if (url === "/api/tyres/t1/transfer") {
        refused = true;
        return Promise.resolve(
          respond(422, {
            code: "TY012",
            message: "this tyre is FITTED; only a tyre in stock is transferred",
          }),
        );
      }
      return Promise.resolve(
        respond(200, {
          tyres: [
            registerTyre({
              id: "t1",
              displayCode: "POS1",
              state: refused ? "FITTED" : "IN_STOCK",
              depotId: refused ? null : "d1",
              depotName: refused ? null : "Johannesburg",
            }),
          ],
        }),
      );
    });

    const user = userEvent.setup();
    renderScreen();
    await screen.findAllByRole("rowheader");

    await user.click(within(rowOf("POS1")).getByRole("button", { name: "Transfer" }));
    const picker = await screen.findByRole("combobox", { name: "Destination for POS1" });
    await within(picker).findByRole("option", { name: "Main Store" });
    await user.selectOptions(picker, "s1");
    await user.click(screen.getByRole("button", { name: "Transfer tyre" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "this tyre is FITTED; only a tyre in stock is transferred",
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "this tyre is FITTED; only a tyre in stock is transferred",
    );

    await user.click(within(rowOf("POS1")).getByRole("button", { name: "Transfer" }));
    await waitFor(() =>
      expect(cellUnder(rowOf("POS1"), "Actions")).toHaveTextContent("Fitted, see the unit"),
    );
  });

  it("shows the confirmation and swaps the row once a disposal's refetch reports the terminal state", async () => {
    let disposed = false;
    vi.mocked(fetch).mockImplementation((input: RequestInfo | URL) => {
      const url = requestedUrl(input);
      if (url === "/api/tyres/t1/dispose") {
        disposed = true;
        return Promise.resolve(respondNoContent());
      }
      return Promise.resolve(
        respond(200, {
          tyres: [
            registerTyre({
              id: "t1",
              displayCode: "POS1",
              state: disposed ? "SCRAPPED" : "IN_STOCK",
            }),
          ],
        }),
      );
    });

    const user = userEvent.setup();
    renderScreen();
    await screen.findAllByRole("rowheader");

    await user.selectOptions(
      screen.getByRole("combobox", { name: /disposal for pos1/i }),
      "SCRAPPED",
    );
    await user.type(screen.getByLabelText(/reason for pos1/i), "casing failure");
    await user.click(screen.getByRole("button", { name: /^dispose$/i }));

    expect(await screen.findByRole("status")).toHaveTextContent(/tyre pos1 was disposed of/i);
    await waitFor(() =>
      expect(
        screen.queryByRole("combobox", { name: /disposal for pos1/i }),
      ).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("status")).toHaveTextContent(/tyre pos1 was disposed of/i);
  });

  it("clears the confirmation once a lookup is submitted", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        respond(200, { tyres: [registerTyre({ id: "t1", displayCode: "POS1" })] }),
      )
      .mockResolvedValueOnce(respondNoContent())
      .mockResolvedValueOnce(
        respond(200, { tyres: [registerTyre({ id: "t1", displayCode: "POS1" })] }),
      )
      .mockResolvedValueOnce(
        respond(200, { tyres: [registerTyre({ id: "t1", displayCode: "POS1" })] }),
      );

    const user = userEvent.setup();
    renderScreen();
    await screen.findAllByRole("rowheader");

    await user.selectOptions(
      screen.getByRole("combobox", { name: /disposal for pos1/i }),
      "SCRAPPED",
    );
    await user.type(screen.getByLabelText(/reason for pos1/i), "casing failure");
    await user.click(screen.getByRole("button", { name: /^dispose$/i }));
    expect(await screen.findByRole("status")).toHaveTextContent(/tyre pos1 was disposed of/i);

    await user.type(screen.getByLabelText(/display code/i), "POS1");
    fireEvent.change(screen.getByLabelText(/as of date/i), { target: { value: "2026-02-01" } });
    await user.click(screen.getByRole("button", { name: /find tyre/i }));

    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("clears the confirmation once the awaiting-cost filter changes", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(
        respond(200, { tyres: [registerTyre({ id: "t1", displayCode: "POS1" })] }),
      )
      .mockResolvedValueOnce(respondNoContent())
      .mockResolvedValueOnce(
        respond(200, { tyres: [registerTyre({ id: "t1", displayCode: "POS1" })] }),
      )
      .mockResolvedValueOnce(respond(200, { tyres: [] }));

    const user = userEvent.setup();
    renderScreen();
    await screen.findAllByRole("rowheader");

    await user.selectOptions(
      screen.getByRole("combobox", { name: /disposal for pos1/i }),
      "SCRAPPED",
    );
    await user.type(screen.getByLabelText(/reason for pos1/i), "casing failure");
    await user.click(screen.getByRole("button", { name: /^dispose$/i }));
    expect(await screen.findByRole("status")).toHaveTextContent(/tyre pos1 was disposed of/i);

    await user.click(screen.getByRole("checkbox", { name: /awaiting cost only/i }));

    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("shows the confirmation and swaps the cell once a costing's refetch clears the backlog flag", async () => {
    let costed = false;
    vi.mocked(fetch).mockImplementation((input: RequestInfo | URL) => {
      const url = requestedUrl(input);
      if (url === "/api/tyres/t1/cost") {
        costed = true;
        return Promise.resolve(respondNoContent());
      }
      return Promise.resolve(
        respond(200, {
          tyres: [registerTyre({ id: "t1", displayCode: "POS1", awaitingCost: !costed })],
        }),
      );
    });

    const user = userEvent.setup();
    renderScreen();
    await screen.findAllByRole("rowheader");

    await user.type(screen.getByLabelText(/purchase price for pos1/i), "1200.00");

    await user.selectOptions(screen.getByLabelText(/cost source for pos1/i), "INVOICE");
    await user.click(screen.getByRole("button", { name: /set cost/i }));

    expect(await screen.findByRole("status")).toHaveTextContent(/tyre pos1's cost was recorded/i);
    await waitFor(() =>
      expect(screen.queryByLabelText(/purchase price for pos1/i)).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("status")).toHaveTextContent(/tyre pos1's cost was recorded/i);
  });

  describe("codes to mark", () => {
    const PENDING = [
      registerTyre({ id: "t1", displayCode: "BAC-00001", codePending: true, receiptId: "r1" }),
      registerTyre({ id: "t2", displayCode: "BAC-00002" }),
    ];

    function mockRegister({
      rows = PENDING,
      count = 1,
      after = rows.map((t) => ({ ...t, codePending: false })),
      afterCount = 0,
      reply = () => respond(200, { tyres: [{ id: "t1", displayCode: "BAC-00001" }] }),
    }: {
      rows?: Tyre[];
      count?: number;
      after?: Tyre[];
      afterCount?: number;
      reply?: () => Response;
    } = {}) {
      let marked = false;
      vi.mocked(fetch).mockImplementation((_input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === "POST") {
          const res = reply();
          if (res.ok) marked = true;
          return Promise.resolve(res);
        }
        return Promise.resolve(
          respond(200, {
            tyres: marked ? after : rows,
            codesToMark: marked ? afterCount : count,
          }),
        );
      });
    }

    function registerReads(): string[] {
      return vi
        .mocked(fetch)
        .mock.calls.filter(([, init]) => init?.method !== "POST")
        .map(([input]) => requestedUrl(input));
    }

    function markPosts(): { url: string; body: unknown }[] {
      return vi
        .mocked(fetch)
        .mock.calls.filter(([, init]) => init?.method === "POST")
        .map(([input, init]) => ({
          url: requestedUrl(input),
          body: typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined,
        }));
    }

    it("names the filter with the queue's count and says which code waits", async () => {
      mockRegister();
      renderScreen();

      expect(
        await screen.findByRole("checkbox", { name: "Codes to mark (1)" }),
      ).toBeInTheDocument();
      expect(
        within(rowOf("BAC-00001")).getByText("Code not yet on the sidewall"),
      ).toBeInTheDocument();
      expect(
        within(rowOf("BAC-00002")).queryByText("Code not yet on the sidewall"),
      ).not.toBeInTheDocument();
    });

    it("switching the filter on reads the queue", async () => {
      mockRegister();
      renderScreen();

      await userEvent.click(await screen.findByRole("checkbox", { name: /codes to mark/i }));

      await waitFor(() => expect(registerReads()).toContain("/api/tyres?codesToMark=true"));
    });

    it("records a marking dated today when the date is left blank, confirms it and refetches", async () => {
      mockRegister();
      renderScreen();
      await screen.findByText("Code not yet on the sidewall");

      await userEvent.click(
        within(rowOf("BAC-00001")).getByRole("button", { name: "Record as marked" }),
      );

      expect(await screen.findByRole("status")).toHaveTextContent(
        "Code BAC-00001 recorded as marked.",
      );
      await waitFor(() =>
        expect(screen.queryByText("Code not yet on the sidewall")).not.toBeInTheDocument(),
      );
      expect(markPosts()).toEqual([{ url: "/api/tyres/t1/code-marked", body: {} }]);
      expect(registerReads().length).toBeGreaterThan(1);
    });

    it("sends a typed day as markedOn", async () => {
      mockRegister();
      renderScreen();
      await screen.findByText("Code not yet on the sidewall");

      fireEvent.change(screen.getByLabelText("Marked on for BAC-00001"), {
        target: { value: "2026-10-01" },
      });
      await userEvent.click(screen.getByRole("button", { name: "Record as marked" }));

      await waitFor(() =>
        expect(markPosts()).toEqual([
          { url: "/api/tyres/t1/code-marked", body: { markedOn: "2026-10-01" } },
        ]),
      );
    });

    it("offers the whole receipt when another loaded row waits on it, and confirms every code", async () => {
      mockRegister({
        rows: [
          registerTyre({ id: "t1", displayCode: "BAC-00001", codePending: true, receiptId: "r1" }),
          registerTyre({ id: "t2", displayCode: "BAC-00002", codePending: true, receiptId: "r1" }),
          registerTyre({ id: "t3", displayCode: "BAC-00003", codePending: true, receiptId: "r2" }),
        ],
        count: 3,
        afterCount: 1,
        reply: () =>
          respond(200, {
            tyres: [
              { id: "t1", displayCode: "BAC-00001" },
              { id: "t2", displayCode: "BAC-00002" },
            ],
          }),
      });
      renderScreen();
      await screen.findAllByText("Code not yet on the sidewall");

      expect(
        within(rowOf("BAC-00003")).queryByRole("button", {
          name: "Record the whole receipt as marked",
        }),
      ).not.toBeInTheDocument();
      await userEvent.click(
        within(rowOf("BAC-00001")).getByRole("button", {
          name: "Record the whole receipt as marked",
        }),
      );

      expect(await screen.findByRole("status")).toHaveTextContent(
        "2 codes recorded as marked: BAC-00001, BAC-00002.",
      );
      expect(markPosts()).toEqual([{ url: "/api/tyre-receipts/r1/codes-marked", body: {} }]);
    });

    it("says the marking is being recorded while the write is in flight", async () => {
      vi.mocked(fetch).mockImplementation((_input: RequestInfo | URL, init?: RequestInit) =>
        init?.method === "POST"
          ? new Promise<Response>(() => undefined)
          : Promise.resolve(respond(200, { tyres: PENDING, codesToMark: 1 })),
      );
      renderScreen();
      await screen.findByText("Code not yet on the sidewall");

      await userEvent.click(screen.getByRole("button", { name: "Record as marked" }));

      expect(await screen.findByRole("button", { name: "Recording…" })).toBeDisabled();
    });

    it("renders the function's own refusal", async () => {
      mockRegister({
        reply: () =>
          respond(422, {
            code: "TY012",
            message: "BAC-00001 has no code waiting to be marked on its sidewall",
          }),
      });
      renderScreen();
      await screen.findByText("Code not yet on the sidewall");

      await userEvent.click(screen.getByRole("button", { name: "Record as marked" }));

      expect(await screen.findByRole("alert")).toHaveTextContent(
        "BAC-00001 has no code waiting to be marked on its sidewall",
      );
    });
  });

  it("links to the retread queue for an actor with LogRetread", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(200, { tyres: [] }));
    renderScreen(["ManageAssets", "LogRetread"]);

    expect(await screen.findByRole("link", { name: /^retreads$/i })).toHaveAttribute(
      "href",
      "/fleet/tyres/retreads",
    );
  });

  it("hides the retreads link for an actor without LogRetread", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(200, { tyres: [] }));
    renderScreen(["ManageAssets"]);

    await screen.findByRole("link", { name: /receive tyres/i });
    expect(screen.queryByRole("link", { name: /^retreads$/i })).not.toBeInTheDocument();
  });

  it("shows an alert with a retry action when the register fails to load, and recovers on retry", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(500, { code: "boom", message: "down" }));
    renderScreen();

    await screen.findByRole("alert");
    const retry = screen.getByRole("button", { name: /retry/i });

    vi.mocked(fetch).mockResolvedValueOnce(respond(200, { tyres: [registerTyre({ id: "t1" })] }));
    await userEvent.click(retry);

    await screen.findAllByRole("rowheader");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("the register's money bases and absences", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("names an estimate, an unknown source and an audit casing value", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, {
        moneyVisible: true,
        tyres: [
          registerTyre({
            id: "t1",
            displayCode: "EST1",
            costSource: "PRICE_LIST_ESTIMATE",
            rateBasis: "PRICE_LIST_ESTIMATE",
          }),
          registerTyre({
            id: "t2",
            displayCode: "UNK1",
            costSource: "UNKNOWN",
            rateBasis: "UNKNOWN",
            casingBasis: "AUDIT",
          }),
        ],
      }),
    );
    renderScreen();

    const estimate = rowOf((await screen.findAllByRole("rowheader"))[0].textContent ?? "");
    expect(cellUnder(estimate, "Purchase price").textContent).toBe("R1,200.00 estimated");
    const unknown = rowOf("UNK1");
    expect(cellUnder(unknown, "Cost per mm").textContent).toBe("R150.25 source not recorded");
    expect(cellUnder(unknown, "Casing value").textContent).toBe("R800.00 audit valuation");
  });

  it("names a retreaded casing's rate the retread cost, and keeps its price's basis", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, {
        moneyVisible: true,
        tyres: [
          registerTyre({
            id: "t1",
            displayCode: "RET1",
            costSource: "PRICE_LIST_ESTIMATE",
            rateBasis: "RETREAD_COST",
          }),
        ],
      }),
    );
    renderScreen();

    await screen.findAllByRole("rowheader");
    const row = rowOf("RET1");
    expect(cellUnder(row, "Purchase price").textContent).toBe("R1,200.00 estimated");
    expect(cellUnder(row, "Cost per mm").textContent).toBe("R150.25 retread cost");
  });

  it("reads an absent figure as not valued, never as a dash", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, {
        moneyVisible: true,
        tyres: [
          registerTyre({
            id: "t1",
            displayCode: "BARE1",
            purchasePrice: null,
            randPerMm: null,
            casingValue: null,
          }),
        ],
      }),
    );
    renderScreen();

    await screen.findAllByRole("rowheader");
    const row = rowOf("BARE1");
    for (const header of ["Purchase price", "Cost per mm", "Casing value"]) {
      expect(cellUnder(row, header).textContent).toBe("Not valued");
    }
  });

  it("names the state in words and shows the retread count of an unfitted casing", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, {
        moneyVisible: true,
        tyres: [
          registerTyre({ id: "t1", displayCode: "STK1", state: "IN_STOCK", retreadCount: 2 }),
          registerTyre({ id: "t2", displayCode: "BRK1", state: "AT_BREAKDOWN_SUPPLIER" }),
        ],
      }),
    );
    renderScreen();

    await screen.findAllByRole("rowheader");
    expect(cellUnder(rowOf("STK1"), "State").textContent).toBe("In stock");
    expect(cellUnder(rowOf("STK1"), "Retreads").textContent).toBe("2");
    expect(cellUnder(rowOf("BRK1"), "State").textContent).toBe("At breakdown supplier");
  });
});
