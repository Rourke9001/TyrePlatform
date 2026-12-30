import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { TyreList } from "./TyreList";
import type { Money } from "../../api/money";
import type { Disposal } from "../../api/tyres";
import {
  type Answer,
  type FakeServer,
  fakeServer,
  held,
  noContent,
  ok,
  refuse,
} from "../../test/fakeServer";
import { registerTyre, renderWithActor, testQueryClient } from "../../test/fixtures";
import { keptWhole } from "../../test/keptWhole";
import { said } from "../../test/said";
import { statusLine, statusLines } from "../../test/statusLines";
import { readFailed } from "../../test/readFailed";

const READ = "GET /api/tyres";
const READ_DEPOTS = "GET /api/depots";
const DISPOSE = "POST /api/tyres/t1/dispose";
const COST = "POST /api/tyres/t1/cost";
const TRANSFER = "POST /api/tyres/t1/transfer";

function renderScreen(capabilities: string[] = ["ManageAssets"], client = testQueryClient()) {
  return renderWithActor(<TyreList />, { capabilities, withRouter: true, client });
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

async function askToDispose(kind: Disposal, typed?: string): Promise<HTMLElement> {
  await userEvent.selectOptions(
    await screen.findByRole("combobox", { name: "Disposal for POS1" }),
    kind,
  );
  if (typed !== undefined) {
    const label = kind === "SOLD" ? "Proceeds for POS1" : "Reason for POS1";
    await userEvent.type(screen.getByLabelText(label), typed);
  }
  await userEvent.click(screen.getByRole("button", { name: "Dispose" }));
  return screen.getByRole("dialog");
}

function answerWith(question: HTMLElement, name: string) {
  return userEvent.click(within(question).getByRole("button", { name }));
}

describe("the tyre register", () => {
  it("lists tyres in natural display-code order regardless of server order", async () => {
    fakeServer({
      [READ]: ok({
        tyres: [
          registerTyre({ id: "t10", displayCode: "POS10" }),
          registerTyre({ id: "t2", displayCode: "POS2" }),
        ],
      }),
    });

    renderScreen();

    const rowHeaders = await screen.findAllByRole("rowheader");
    expect(rowHeaders.map((el) => el.textContent)).toEqual(["POS2", "POS10"]);
  });

  it("formats money in the tenant's currency under a cost per mm column", async () => {
    fakeServer({
      [READ]: ok({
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
    });

    renderScreen();

    expect(await screen.findByRole("cell", { name: "R4,319.91 actual cost" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "R205.7100 actual cost" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "R1,837.50 actual cost" })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Cost per mm" })).toBeInTheDocument();
  });

  it("filters to the awaiting-cost backlog when the toggle is switched on", async () => {
    const server = fakeServer({
      [READ]: ok({ tyres: [registerTyre({ id: "t1" })] }),
      "GET /api/tyres?awaitingCost=true": ok({
        tyres: [registerTyre({ id: "t1", awaitingCost: true })],
      }),
    });

    renderScreen();
    await screen.findAllByRole("rowheader");

    await userEvent.click(screen.getByRole("checkbox", { name: /awaiting cost only/i }));
    await screen.findAllByRole("rowheader");

    expect(server.sent("GET /api/tyres?awaitingCost=true")).toHaveLength(1);
  });

  it("shows every match for a code+date lookup and the resolve-by-eye note when more than one carried it", async () => {
    const server = fakeServer({
      [READ]: ok({ tyres: [registerTyre({ id: "t1" })] }),
      "GET /api/tyres?code=DUP1&on=2026-02-01": ok({
        tyres: [
          registerTyre({ id: "dup-a", displayCode: "DUP1" }),
          registerTyre({ id: "dup-b", displayCode: "DUP1" }),
        ],
      }),
    });

    renderScreen();
    await screen.findAllByRole("rowheader");

    await userEvent.type(screen.getByLabelText(/display code/i), "DUP1");
    fireEvent.change(screen.getByLabelText(/as of date/i), { target: { value: "2026-02-01" } });
    await userEvent.click(screen.getByRole("button", { name: /find tyre/i }));

    const rowHeaders = await screen.findAllByRole("rowheader");
    expect(rowHeaders).toHaveLength(2);
    expect(server.sent("GET /api/tyres?code=DUP1&on=2026-02-01")).toHaveLength(1);
    expect(
      screen.getByText(/two tyres carried code dup1.*resolve by eye.*never guesses/i),
    ).toBeInTheDocument();
  });

  it("does not show the resolve-by-eye note for a lookup with a single match", async () => {
    fakeServer({
      [READ]: ok({ tyres: [registerTyre({ id: "t1" })] }),
      "GET /api/tyres?code=SOLO1&on=2026-02-01": ok({
        tyres: [registerTyre({ id: "t1", displayCode: "SOLO1" })],
      }),
    });

    renderScreen();
    await screen.findAllByRole("rowheader");

    await userEvent.type(screen.getByLabelText(/display code/i), "SOLO1");
    fireEvent.change(screen.getByLabelText(/as of date/i), { target: { value: "2026-02-01" } });
    await userEvent.click(screen.getByRole("button", { name: /find tyre/i }));

    await screen.findAllByRole("rowheader");
    expect(screen.queryByText(/resolve by eye/i)).not.toBeInTheDocument();
  });

  it("shows the reason field only for a scrap and the proceeds field only for a sale", async () => {
    fakeServer({
      [READ]: ok({
        tyres: [registerTyre({ id: "t1", displayCode: "POS1", disposals: ["SCRAPPED", "SOLD"] })],
      }),
    });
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
    fakeServer({
      [READ]: ok({
        tyres: [registerTyre({ id: "t1", displayCode: "POS1", disposals: ["LOST", "SOLD"] })],
      }),
    });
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
    fakeServer({
      [READ]: ok({
        tyres: [
          registerTyre({ id: "t1", displayCode: "POS1", state: "SCRAPPED" }),
          registerTyre({ id: "t2", displayCode: "POS2", state: "IN_STOCK" }),
        ],
      }),
    });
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

  it.each([
    {
      name: "a scrap",
      kind: "SCRAPPED" as const,
      typed: "casing failure",
      title: "Scrap POS1?",
      first: ["Reason: casing failure"],
      action: "Scrap tyre",
      body: { disposal: "SCRAPPED", reason: "casing failure" },
    },
    {
      name: "a sale",
      kind: "SOLD" as const,
      typed: "1450.5",
      title: "Record POS1 as sold?",
      first: ["Sold for R1,450.50."],
      action: "Record as sold",
      body: { disposal: "SOLD", proceeds: "1450.5" },
    },
    {
      name: "a sale typed with zeros in front",
      kind: "SOLD" as const,
      typed: "001450.5",
      title: "Record POS1 as sold?",
      first: ["Sold for R1,450.50."],
      action: "Record as sold",
      body: { disposal: "SOLD", proceeds: "1450.5" },
    },
    {
      name: "a loss",
      kind: "LOST" as const,
      title: "Record POS1 as lost?",
      first: [],
      action: "Record as lost",
      body: { disposal: "LOST" },
    },
  ])(
    "IR-UI-009 the first press on Dispose for $name sends nothing and asks about the tyre by its code",
    async ({ kind, typed, title, first, action, body }) => {
      const tyre = registerTyre({
        id: "t1",
        displayCode: "POS1",
        disposals: ["SCRAPPED", "SOLD", "LOST"],
      });
      const server = fakeServer({ [READ]: ok({ tyres: [tyre] }), [DISPOSE]: noContent });
      renderScreen();

      const question = await askToDispose(kind, typed);
      expect(question).toHaveAccessibleName(title);
      expect(keptWhole(question)).toEqual(["POS1"]);
      expect(said(question)).toEqual([
        ...first,
        "It leaves the fleet. Its history stays.",
        "This cannot be undone.",
      ]);
      expect(within(question).getByText("This cannot be undone.")).toHaveProperty(
        "tagName",
        "STRONG",
      );
      expect(server.sent(DISPOSE)).toEqual([]);

      await answerWith(question, action);
      await waitFor(() => expect(server.sent(READ)).toHaveLength(2));
      expect(server.sent(DISPOSE)).toEqual([body]);
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it("refuses a reason of only spaces at its field, and asks nothing", async () => {
    fakeServer({ [READ]: ok({ tyres: [registerTyre({ id: "t1", displayCode: "POS1" })] }) });
    renderScreen();
    await userEvent.selectOptions(
      await screen.findByRole("combobox", { name: "Disposal for POS1" }),
      "SCRAPPED",
    );
    const reason = screen.getByLabelText("Reason for POS1");
    await userEvent.type(reason, "   ");
    await userEvent.click(screen.getByRole("button", { name: "Dispose" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(reason).toBeInvalid();
    expect(reason).toHaveAccessibleDescription("Give a reason for scrapping it.");
    expect(reason).toHaveFocus();

    await userEvent.type(reason, "worn");
    expect(reason).toBeValid();
    expect(screen.queryByText("Give a reason for scrapping it.")).toBeNull();
  });

  it("keeps the tyre and what was typed on Keep it", async () => {
    const server = fakeServer({
      [READ]: ok({ tyres: [registerTyre({ id: "t1", displayCode: "POS1" })] }),
      [DISPOSE]: noContent,
    });
    renderScreen();

    await answerWith(await askToDispose("SCRAPPED", "casing failure"), "Keep it");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByLabelText("Reason for POS1")).toHaveValue("casing failure");
    expect(screen.getByRole("button", { name: "Dispose" })).toHaveFocus();
    expect(server.sent(DISPOSE)).toEqual([]);
  });

  it("sends one disposal for a double press, and stays open while it saves", async () => {
    const server = fakeServer({
      [READ]: ok({ tyres: [registerTyre({ id: "t1", displayCode: "POS1" })] }),
      [DISPOSE]: held().answer,
    });
    renderScreen();

    const question = await askToDispose("LOST");
    await userEvent.dblClick(within(question).getByRole("button", { name: "Record as lost" }));
    await userEvent.keyboard("{Escape}");
    expect(question).toBeInTheDocument();
    expect(server.sent(DISPOSE)).toHaveLength(1);
  });

  it("speaks the server's own refusal of a disposal inside the question, and then beside the form until it is sent again", async () => {
    fakeServer({
      [READ]: ok({ tyres: [registerTyre({ id: "t1", displayCode: "POS1" })] }),
      [DISPOSE]: refuse(422, "TY012", "no such tyre in this fleet"),
    });
    renderScreen();

    const question = await askToDispose("SCRAPPED", "casing failure");
    await answerWith(question, "Scrap tyre");
    expect(await within(question).findByRole("alert")).toHaveTextContent(
      "no such tyre in this fleet",
    );

    await answerWith(question, "Keep it");
    expect(screen.getByRole("alert")).toHaveTextContent("no such tyre in this fleet");
    await userEvent.click(screen.getByRole("button", { name: "Dispose" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    await answerWith(screen.getByRole("dialog"), "Keep it");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("refuses proceeds the server would round, at the field", async () => {
    fakeServer({
      [READ]: ok({
        tyres: [registerTyre({ id: "t1", displayCode: "POS1", disposals: ["SOLD"] })],
      }),
    });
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
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("refuses locally, without sending a request, when proceeds is whitespace only", async () => {
    fakeServer({
      [READ]: ok({
        tyres: [registerTyre({ id: "t1", displayCode: "POS1", disposals: ["SOLD"] })],
      }),
    });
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
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("says one thing at a time when a form that was refused is sent again incomplete", async () => {
    fakeServer({
      [READ]: ok({ tyres: [registerTyre({ id: "t1", displayCode: "POS1", disposals: ["SOLD"] })] }),
      [DISPOSE]: refuse(422, "TY012", "no such tyre in this fleet"),
    });
    renderScreen();
    const question = await askToDispose("SOLD", "100");
    await answerWith(question, "Record as sold");
    await within(question).findByRole("alert");
    await answerWith(question, "Keep it");

    await userEvent.clear(screen.getByLabelText("Proceeds for POS1"));
    await userEvent.type(screen.getByLabelText("Proceeds for POS1"), " ");
    await userEvent.click(screen.getByRole("button", { name: "Dispose" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Proceeds are required");
  });

  it("falls back to a generic message for a disposal refusal with an unrecognised code", async () => {
    fakeServer({
      [READ]: ok({ tyres: [registerTyre({ id: "t1", displayCode: "POS1" })] }),
      [DISPOSE]: refuse(500, "boom", "unrecognised"),
    });
    renderScreen();

    await answerWith(await askToDispose("LOST"), "Record as lost");

    const alert = await screen.findByRole("alert");
    expect(alert).not.toHaveTextContent(/unrecognised/i);
    expect(alert).toHaveTextContent(/could not be disposed/i);
  });

  it("links each code to its tyre's history", async () => {
    fakeServer({
      [READ]: ok({ tyres: [registerTyre({ id: "t7", displayCode: "POS7" })] }),
    });
    renderScreen();
    await screen.findAllByRole("rowheader");

    expect(within(rowOf("POS7")).getByRole("link", { name: "POS7" })).toHaveAttribute(
      "href",
      "/fleet/tyres/t7/history",
    );
  });

  it("a receipted tyre points to its receipt", async () => {
    fakeServer({
      [READ]: ok({
        tyres: [
          registerTyre({ id: "t1", displayCode: "POS1", awaitingCost: true, receiptId: "r1" }),
        ],
      }),
    });
    renderScreen();
    await screen.findAllByRole("rowheader");

    expect(screen.getByRole("link", { name: "Price it on its receipt" })).toHaveAttribute(
      "href",
      "/fleet/tyres/receipts",
    );
    expect(screen.queryByLabelText(/purchase price for pos1/i)).not.toBeInTheDocument();
  });

  it("offers a price input, a cost-source select, and submit for a tyre still awaiting cost", async () => {
    fakeServer({
      [READ]: ok({
        tyres: [registerTyre({ id: "t1", displayCode: "POS1", awaitingCost: true })],
      }),
    });
    renderScreen();
    await screen.findAllByRole("rowheader");

    expect(screen.getByLabelText(/purchase price for pos1/i)).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /cost source for pos1/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /set cost/i })).toBeInTheDocument();
  });

  it("offers the cost form when the server hides the money, same as DisposeForm", async () => {
    fakeServer({
      [READ]: ok({
        tyres: [registerTyre({ id: "t1", displayCode: "POS1", awaitingCost: true })],
      }),
    });
    renderScreen(["ManageAssets"]);
    await screen.findAllByRole("rowheader");

    expect(screen.getByLabelText(/purchase price for pos1/i)).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /cost source for pos1/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /set cost/i })).toBeInTheDocument();
  });

  it("shows a dash, never a cost form, for a tyre that already has a cost recorded", async () => {
    fakeServer({
      [READ]: ok({
        tyres: [registerTyre({ id: "t1", displayCode: "POS1", awaitingCost: false })],
      }),
    });
    renderScreen(["ManageAssets"]);
    await screen.findAllByRole("rowheader");

    const row = screen.getByRole("rowheader", { name: "POS1" }).closest("tr");
    if (!row) throw new Error("row for POS1 not found");
    expect(cellUnder(row, "Set cost").textContent).toBe("—");
    expect(within(row).queryByLabelText(/purchase price for pos1/i)).not.toBeInTheDocument();
    expect(within(row).queryByRole("button", { name: /set cost/i })).not.toBeInTheDocument();
  });

  it("posts the typed price and cost source, then refreshes the register", async () => {
    const server = fakeServer({
      [READ]: [
        ok({
          tyres: [registerTyre({ id: "t1", displayCode: "POS1", awaitingCost: true })],
        }),
        ok({
          tyres: [registerTyre({ id: "t1", displayCode: "POS1", awaitingCost: false })],
        }),
      ],
      [COST]: noContent,
    });

    renderScreen();
    await screen.findAllByRole("rowheader");

    await userEvent.type(screen.getByLabelText(/purchase price for pos1/i), "925.50");
    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: /cost source for pos1/i }),
      "PRICE_LIST_ESTIMATE",
    );
    await userEvent.click(screen.getByRole("button", { name: /set cost/i }));

    await waitFor(() => expect(server.sent(READ)).toHaveLength(2));
    expect(server.sent(COST)).toEqual([{ price: "925.50", source: "PRICE_LIST_ESTIMATE" }]);
  });

  it("falls back to a cost-specific message for a refusal with an unrecognised code", async () => {
    fakeServer({
      [READ]: ok({
        tyres: [registerTyre({ id: "t1", displayCode: "POS1", awaitingCost: true })],
      }),
      [COST]: refuse(500, "boom", "unrecognised"),
    });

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
    fakeServer({
      [READ]: ok({
        tyres: [registerTyre({ id: "t1", displayCode: "POS1", awaitingCost: true })],
      }),
      [COST]: refuse(422, "TY013", "this tyre's cost is already recorded"),
    });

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
    fakeServer({
      [READ]: ok({
        moneyVisible: false,
        tyres: [
          registerTyre({ id: "t1", purchasePrice: null, randPerMm: null, casingValue: null }),
        ],
      }),
    });
    renderScreen();

    await screen.findAllByRole("rowheader");
    for (const name of [/purchase price/i, /cost per mm/i, /casing value/i]) {
      expect(screen.queryByRole("columnheader", { name })).not.toBeInTheDocument();
    }
    expect(screen.queryByText(/not valued/i)).not.toBeInTheDocument();
  });

  it("shows the money columns when the server shows the money", async () => {
    fakeServer({
      [READ]: ok({ moneyVisible: true, tyres: [registerTyre({ id: "t1" })] }),
    });
    renderScreen(["ManageAssets", "ViewValuation"]);

    await screen.findAllByRole("rowheader");
    expect(screen.getByRole("columnheader", { name: /purchase price/i })).toBeInTheDocument();
    expect(screen.getByText("R1,200.00")).toBeInTheDocument();
  });

  it("links to the receive-tyres screen", async () => {
    fakeServer({ [READ]: ok({ tyres: [] }) });
    renderScreen();

    const link = await screen.findByRole("link", { name: /receive tyres/i });
    expect(link).toHaveAttribute("href", "/fleet/tyres/new");
  });

  it("offers Transfer and Dispose for a tyre IN_STOCK, never dispatch or return", async () => {
    fakeServer({
      [READ]: ok({ tyres: [registerTyre({ id: "t1", displayCode: "POS1", state: "IN_STOCK" })] }),
    });
    renderScreen();
    await screen.findAllByRole("rowheader");

    expect(screen.getByRole("button", { name: "Transfer" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /disposal for pos1/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /return to stock/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: /destination/i })).not.toBeInTheDocument();
  });

  it("offers return to stock, dispatch and dispose for a REMOVED tyre", async () => {
    fakeServer({
      [READ]: ok({ tyres: [registerTyre({ id: "t1", displayCode: "POS1", state: "REMOVED" })] }),
    });
    renderScreen();
    await screen.findAllByRole("rowheader");

    expect(screen.getByRole("button", { name: /return to stock/i })).toBeInTheDocument();
    expect(screen.getByRole("radiogroup", { name: /destination/i })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: /disposal for pos1/i })).toBeInTheDocument();
  });

  it("offers only return to stock, no dispose control, for a tyre AT_BREAKDOWN_SUPPLIER", async () => {
    fakeServer({
      [READ]: ok({
        tyres: [registerTyre({ id: "t1", displayCode: "POS1", state: "AT_BREAKDOWN_SUPPLIER" })],
      }),
    });
    renderScreen();
    await screen.findAllByRole("rowheader");

    expect(screen.getByRole("button", { name: /return to stock/i })).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: /disposal for pos1/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: /destination/i })).not.toBeInTheDocument();
  });

  it("tells the operator to log the return under Retreads for a tyre AT_RETREADER, and offers no form", async () => {
    fakeServer({
      [READ]: ok({
        tyres: [registerTyre({ id: "t1", displayCode: "POS1", state: "AT_RETREADER" })],
      }),
    });
    renderScreen();
    await screen.findAllByRole("rowheader");

    expect(
      screen.getByText(/at the retreader.*log the return under retreads/i),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /return to stock/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: /disposal for pos1/i })).not.toBeInTheDocument();
  });

  it("shows a see-the-unit note for a FITTED tyre, and offers no form", async () => {
    fakeServer({
      [READ]: ok({ tyres: [registerTyre({ id: "t1", displayCode: "POS1", state: "FITTED" })] }),
    });
    renderScreen();
    await screen.findAllByRole("rowheader");

    expect(cellUnder(rowOf("POS1"), "Actions")).toHaveTextContent(/fitted, see the unit/i);
    expect(screen.queryByRole("button", { name: /return to stock/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: /disposal for pos1/i })).not.toBeInTheDocument();
  });

  it("shows the confirmation and swaps the row once a dispatch's refetch reports the new state", async () => {
    const tyre = registerTyre({ id: "t1", displayCode: "POS1", state: "REMOVED" });
    fakeServer({
      [READ]: [ok({ tyres: [tyre] }), ok({ tyres: [{ ...tyre, state: "AT_RETREADER" }] })],
      "GET /api/depots?type=RETREADER": ok([{ id: "r1", name: "Retread Co", type: "RETREADER" }]),
      "POST /api/tyres/t1/dispatch": ok({}),
    });

    const user = userEvent.setup();
    renderScreen();
    await screen.findAllByRole("rowheader");

    await user.click(screen.getByRole("radio", { name: "Retreader" }));
    const depotSelect = await screen.findByRole("combobox", { name: /depot for pos1/i });
    await user.selectOptions(depotSelect, "r1");
    await user.click(screen.getByRole("button", { name: /^dispatch$/i }));

    expect(await statusLine()).toHaveTextContent(/tyre pos1 was sent to the retreader/i);
    expect(
      await screen.findByText(/at the retreader.*log the return under retreads/i),
    ).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: /destination/i })).not.toBeInTheDocument();
    expect(statusLines()[0]).toHaveTextContent(/tyre pos1 was sent to the retreader/i);
  });

  it("shows the confirmation and swaps the row once a return's refetch reports the new state", async () => {
    const tyre = registerTyre({ id: "t1", displayCode: "POS1", state: "REMOVED" });
    fakeServer({
      [READ]: [ok({ tyres: [tyre] }), ok({ tyres: [{ ...tyre, state: "IN_STOCK" }] })],
      "POST /api/tyres/t1/return": noContent,
    });

    const user = userEvent.setup();
    renderScreen();
    await screen.findAllByRole("rowheader");

    await user.click(screen.getByRole("button", { name: /return to stock/i }));

    expect(await statusLine()).toHaveTextContent(/tyre pos1 was returned to stock/i);
    expect(await screen.findByRole("combobox", { name: /disposal for pos1/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /return to stock/i })).not.toBeInTheDocument();
    expect(statusLines()[0]).toHaveTextContent(/tyre pos1 was returned to stock/i);
  });

  it("names where each tyre is held", async () => {
    fakeServer({
      [READ]: ok({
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
    });
    renderScreen();
    await screen.findAllByRole("rowheader");

    expect(cellUnder(rowOf("A1"), "Location")).toHaveTextContent("Johannesburg");
    expect(cellUnder(rowOf("A2"), "Location")).toHaveTextContent("Retread Co");
  });

  it("points a fitted tyre's location to its unit, not to a depot", async () => {
    fakeServer({
      [READ]: ok({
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
    });
    renderScreen();
    await screen.findAllByRole("rowheader");

    expect(cellUnder(rowOf("A1"), "Location").textContent).toBe("Fitted, see the unit");
  });

  it("shows a dash for the location of a tyre with no depot, in stock or sold", async () => {
    fakeServer({
      [READ]: ok({
        tyres: [
          registerTyre({ id: "a1", displayCode: "A1" }),
          registerTyre({ id: "a2", displayCode: "A2", state: "SOLD" }),
        ],
      }),
    });
    renderScreen();
    await screen.findAllByRole("rowheader");

    expect(cellUnder(rowOf("A1"), "Location").textContent).toBe("—");
    expect(cellUnder(rowOf("A2"), "Location").textContent).toBe("—");
  });

  it("shows the confirmation and moves the location once a transfer's refetch reports it", async () => {
    const tyre = registerTyre({
      id: "t1",
      displayCode: "POS1",
      depotId: "d1",
      depotName: "Johannesburg",
    });
    const server = fakeServer({
      [READ]: [
        ok({ tyres: [tyre] }),
        ok({ tyres: [{ ...tyre, depotId: "s1", depotName: "Main Store" }] }),
      ],
      [READ_DEPOTS]: ok([
        { id: "d1", name: "Johannesburg", type: "DEPOT" },
        { id: "s1", name: "Main Store", type: "STORE" },
      ]),
      [TRANSFER]: noContent,
    });

    const user = userEvent.setup();
    renderScreen();
    await screen.findAllByRole("rowheader");

    await user.click(within(rowOf("POS1")).getByRole("button", { name: "Transfer" }));
    const picker = await screen.findByRole("combobox", { name: "Destination for POS1" });
    await within(picker).findByRole("option", { name: "Main Store" });
    await user.selectOptions(picker, "s1");
    await user.click(screen.getByRole("button", { name: "Transfer tyre" }));

    expect(await statusLine()).toHaveTextContent("Tyre POS1 was transferred to Main Store.");
    await waitFor(() =>
      expect(cellUnder(rowOf("POS1"), "Location")).toHaveTextContent("Main Store"),
    );
    expect(server.sent(TRANSFER)).toEqual([{ toDepotId: "s1" }]);
    expect(statusLines()[0]).toHaveTextContent("Tyre POS1 was transferred to Main Store.");
  });

  it("keeps a refusal for a tyre no longer in stock until the form is closed", async () => {
    const tyre = registerTyre({
      id: "t1",
      displayCode: "POS1",
      depotId: "d1",
      depotName: "Johannesburg",
    });
    fakeServer({
      [READ]: [
        ok({ tyres: [tyre] }),
        ok({ tyres: [{ ...tyre, state: "FITTED", depotId: null, depotName: null }] }),
      ],
      [READ_DEPOTS]: ok([
        { id: "d1", name: "Johannesburg", type: "DEPOT" },
        { id: "s1", name: "Main Store", type: "STORE" },
      ]),
      [TRANSFER]: refuse(422, "TY012", "this tyre is FITTED; only a tyre in stock is transferred"),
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
    const tyre = registerTyre({ id: "t1", displayCode: "POS1" });
    fakeServer({
      [READ]: [ok({ tyres: [tyre] }), ok({ tyres: [{ ...tyre, state: "SCRAPPED" }] })],
      [DISPOSE]: noContent,
    });
    renderScreen();

    await answerWith(await askToDispose("SCRAPPED", "casing failure"), "Scrap tyre");

    expect(await statusLine()).toHaveTextContent(/tyre pos1 was disposed of/i);
    await waitFor(() =>
      expect(
        screen.queryByRole("combobox", { name: /disposal for pos1/i }),
      ).not.toBeInTheDocument(),
    );
    expect(statusLines()[0]).toHaveTextContent(/tyre pos1 was disposed of/i);
  });

  it("clears the confirmation once a lookup is submitted", async () => {
    fakeServer({
      [READ]: ok({ tyres: [registerTyre({ id: "t1", displayCode: "POS1" })] }),
      [DISPOSE]: noContent,
      "GET /api/tyres?code=POS1&on=2026-02-01": ok({
        tyres: [registerTyre({ id: "t1", displayCode: "POS1" })],
      }),
    });

    const user = userEvent.setup();
    renderScreen();
    await screen.findAllByRole("rowheader");

    await answerWith(await askToDispose("SCRAPPED", "casing failure"), "Scrap tyre");
    expect(await statusLine()).toHaveTextContent(/tyre pos1 was disposed of/i);

    await user.type(screen.getByLabelText(/display code/i), "POS1");
    fireEvent.change(screen.getByLabelText(/as of date/i), { target: { value: "2026-02-01" } });
    await user.click(screen.getByRole("button", { name: /find tyre/i }));

    expect(statusLines()).toEqual([]);
  });

  it("clears the confirmation once the awaiting-cost filter changes", async () => {
    fakeServer({
      [READ]: ok({ tyres: [registerTyre({ id: "t1", displayCode: "POS1" })] }),
      [DISPOSE]: noContent,
      "GET /api/tyres?awaitingCost=true": ok({ tyres: [] }),
    });

    const user = userEvent.setup();
    renderScreen();
    await screen.findAllByRole("rowheader");

    await answerWith(await askToDispose("SCRAPPED", "casing failure"), "Scrap tyre");
    expect(await statusLine()).toHaveTextContent(/tyre pos1 was disposed of/i);

    await user.click(screen.getByRole("checkbox", { name: /awaiting cost only/i }));

    expect(statusLines()).toEqual([]);
  });

  it("shows the confirmation and swaps the cell once a costing's refetch clears the backlog flag", async () => {
    const tyre = registerTyre({ id: "t1", displayCode: "POS1", awaitingCost: true });
    fakeServer({
      [READ]: [ok({ tyres: [tyre] }), ok({ tyres: [{ ...tyre, awaitingCost: false }] })],
      [COST]: noContent,
    });

    const user = userEvent.setup();
    renderScreen();
    await screen.findAllByRole("rowheader");

    await user.type(screen.getByLabelText(/purchase price for pos1/i), "1200.00");

    await user.selectOptions(screen.getByLabelText(/cost source for pos1/i), "INVOICE");
    await user.click(screen.getByRole("button", { name: /set cost/i }));

    expect(await statusLine()).toHaveTextContent(/tyre pos1's cost was recorded/i);
    await waitFor(() =>
      expect(screen.queryByLabelText(/purchase price for pos1/i)).not.toBeInTheDocument(),
    );
    expect(statusLines()[0]).toHaveTextContent(/tyre pos1's cost was recorded/i);
  });

  describe("codes to mark", () => {
    const PENDING = [
      registerTyre({ id: "t1", displayCode: "BAC-00001", codePending: true, receiptId: "r1" }),
      registerTyre({ id: "t2", displayCode: "BAC-00002" }),
    ];

    const MARK = "POST /api/tyres/t1/code-marked";
    const QUEUE = "GET /api/tyres?codesToMark=true";
    const MARKED = ok({ tyres: [{ id: "t1", displayCode: "BAC-00001" }] });

    function serve(more: Record<string, Answer> = {}): FakeServer {
      const marked = PENDING.map((t) => ({ ...t, codePending: false }));
      return fakeServer({
        [READ]: [ok({ tyres: PENDING, codesToMark: 1 }), ok({ tyres: marked, codesToMark: 0 })],
        [MARK]: MARKED,
        ...more,
      });
    }

    it("names the filter with the queue's count and says which code waits", async () => {
      serve();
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
      const server = serve({ [QUEUE]: ok({ tyres: PENDING, codesToMark: 1 }) });
      renderScreen();

      await userEvent.click(await screen.findByRole("checkbox", { name: /codes to mark/i }));

      await waitFor(() => expect(server.sent(QUEUE)).toHaveLength(1));
    });

    it("records a marking dated today when the date is left blank, confirms it and refetches", async () => {
      const server = serve();
      renderScreen();
      await screen.findByText("Code not yet on the sidewall");

      await userEvent.click(
        within(rowOf("BAC-00001")).getByRole("button", { name: "Record as marked" }),
      );

      expect(await statusLine()).toHaveTextContent("Code BAC-00001 recorded as marked.");
      await waitFor(() =>
        expect(screen.queryByText("Code not yet on the sidewall")).not.toBeInTheDocument(),
      );
      expect(server.sent(MARK)).toEqual([{}]);
    });

    it("sends a typed day as markedOn", async () => {
      const server = serve();
      renderScreen();
      await screen.findByText("Code not yet on the sidewall");

      fireEvent.change(screen.getByLabelText("Marked on for BAC-00001"), {
        target: { value: "2026-10-01" },
      });
      await userEvent.click(screen.getByRole("button", { name: "Record as marked" }));

      await waitFor(() => expect(server.sent(MARK)).toEqual([{ markedOn: "2026-10-01" }]));
    });

    it("offers the whole receipt when another loaded row waits on it, and confirms every code", async () => {
      const MARK_ALL = "POST /api/tyre-receipts/r1/codes-marked";
      const server = fakeServer({
        [READ]: ok({
          tyres: [
            registerTyre({
              id: "t1",
              displayCode: "BAC-00001",
              codePending: true,
              receiptId: "r1",
            }),
            registerTyre({
              id: "t2",
              displayCode: "BAC-00002",
              codePending: true,
              receiptId: "r1",
            }),
            registerTyre({
              id: "t3",
              displayCode: "BAC-00003",
              codePending: true,
              receiptId: "r2",
            }),
          ],
          codesToMark: 3,
        }),
        [MARK_ALL]: ok({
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

      expect(await statusLine()).toHaveTextContent(
        "2 codes recorded as marked: BAC-00001, BAC-00002.",
      );
      expect(server.sent(MARK_ALL)).toEqual([{}]);
    });

    it("says the marking is being recorded while the write is in flight", async () => {
      serve({ [MARK]: held().answer });
      renderScreen();
      await screen.findByText("Code not yet on the sidewall");

      await userEvent.click(screen.getByRole("button", { name: "Record as marked" }));

      expect(await screen.findByRole("button", { name: "Recording…" })).toBeDisabled();
    });

    it("renders the function's own refusal", async () => {
      serve({
        [MARK]: refuse(422, "TY012", "BAC-00001 has no code waiting to be marked on its sidewall"),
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
    fakeServer({ [READ]: ok({ tyres: [] }) });
    renderScreen(["ManageAssets", "LogRetread"]);

    expect(await screen.findByRole("link", { name: /^retreads$/i })).toHaveAttribute(
      "href",
      "/fleet/tyres/retreads",
    );
  });

  it("hides the retreads link for an actor without LogRetread", async () => {
    fakeServer({ [READ]: ok({ tyres: [] }) });
    renderScreen(["ManageAssets"]);

    await screen.findByRole("link", { name: /receive tyres/i });
    expect(screen.queryByRole("link", { name: /^retreads$/i })).not.toBeInTheDocument();
  });

  it("goes on in the row's own form once its depots come on Try again", async () => {
    fakeServer({
      [READ]: ok({
        tyres: ["1", "2"].map((n) => registerTyre({ id: `t${n}`, displayCode: `POS${n}` })),
      }),
      [READ_DEPOTS]: [
        refuse(500, "boom", "down"),
        ok([{ id: "d2", name: "Durban", type: "DEPOT" }]),
      ],
    });
    renderScreen();
    await screen.findAllByRole("rowheader");
    const row = within(rowOf("POS2"));
    await userEvent.click(row.getByRole("button", { name: "Transfer" }));
    (await row.findByRole("button", { name: "Try again" })).focus();
    await userEvent.keyboard("{Enter}");
    expect(await row.findByRole("combobox", { name: "Destination for POS2" })).toHaveFocus();
  });

  it("says that the tyres did not load, and shows them on Try again", async () => {
    fakeServer({
      [READ]: [refuse(500, "boom", "down"), ok({ tyres: [registerTyre({ id: "t1" })] })],
    });
    renderScreen();

    expect(await screen.findByRole("alert")).toHaveTextContent("We could not load the tyres.");
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    await screen.findAllByRole("rowheader");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("a register with nothing to show", () => {
  const nothing = ok({ tyres: [], codesToMark: 3 });

  it("offers the first step when no filter is on", async () => {
    fakeServer({ [READ]: nothing });
    renderScreen();
    const heading = await screen.findByRole("heading", { name: "No tyres yet" });
    const empty = heading.closest<HTMLElement>(".tr-empty");
    if (empty === null) throw new Error("the heading stands in no empty state");
    expect(within(empty).getByRole("link", { name: "Receive tyres" })).toHaveAttribute(
      "href",
      "/fleet/tyres/new",
    );
  });

  it("names both filters that are on, keeps the focus on each, and clears them by keyboard", async () => {
    fakeServer({
      [READ]: ok({ tyres: [registerTyre({ id: "t1" })], codesToMark: 3 }),
      "GET /api/tyres?awaitingCost=true": nothing,
      "GET /api/tyres?awaitingCost=true&codesToMark=true": nothing,
    });
    const user = userEvent.setup();
    renderScreen();
    const awaiting = await screen.findByRole("checkbox", { name: "Awaiting cost only" });
    awaiting.focus();
    await user.keyboard(" ");
    expect(
      await screen.findByText("Awaiting cost only may be hiding the rest."),
    ).toBeInTheDocument();
    expect(awaiting).toHaveFocus();

    const toMark = screen.getByRole("checkbox", { name: "Codes to mark (3)" });
    toMark.focus();
    await user.keyboard(" ");
    expect(
      await screen.findByText("Awaiting cost only and Codes to mark may be hiding the rest."),
    ).toBeInTheDocument();
    expect(toMark).toHaveFocus();

    screen.getByRole("button", { name: "Clear them" }).focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("rowheader", { name: "POS1" });
    expect(awaiting).not.toBeChecked();
    expect(toMark).not.toBeChecked();
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  });

  it("names the code and its day, and clears them out of their boxes", async () => {
    fakeServer({
      [READ]: ok({ tyres: [registerTyre({ id: "t1" })] }),
      "GET /api/tyres?code=GONE1&on=2026-02-01": nothing,
    });
    renderScreen();
    await userEvent.type(screen.getByLabelText("Display code"), "GONE1");
    fireEvent.change(screen.getByLabelText("As of date"), { target: { value: "2026-02-01" } });
    await userEvent.click(screen.getByRole("button", { name: "Find tyre" }));

    expect(
      await screen.findByText("Code GONE1 on 01 Feb 2026 may be hiding the rest."),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Clear it" }));
    await screen.findByRole("rowheader", { name: "POS1" });
    expect(screen.getByLabelText("Display code")).toHaveValue("");
    expect(screen.getByLabelText("As of date")).toHaveValue("");
  });
});

describe("a refresh of the register that fails", () => {
  const down = refuse(500, "internal", "down");

  it("keeps the rows, the count, an open form and what is typed in it", async () => {
    const server = fakeServer({
      [READ]: ok({
        codesToMark: 2,
        tyres: [
          registerTyre({ id: "t1", awaitingCost: true }),
          registerTyre({ id: "t2", displayCode: "POS2" }),
        ],
      }),
      [READ_DEPOTS]: ok([{ id: "d9", name: "Durban", type: "DEPOT" }]),
    });
    const client = testQueryClient();
    renderScreen(undefined, client);
    const row = (await screen.findByRole("rowheader", { name: "POS2" })).closest("tr");
    if (row === null) throw new Error("no row for POS2");
    await userEvent.click(within(row).getByRole("button", { name: "Transfer" }));
    const picker = await screen.findByRole("combobox", { name: "Destination for POS2" });
    await userEvent.selectOptions(picker, "d9");
    const cost = screen.getByLabelText("Purchase price for POS1");
    await userEvent.type(cost, "4319.91");

    server.now(READ, down);
    await act(() => client.refetchQueries());
    expect(await screen.findByText("We could not check the tyres.")).toBeInTheDocument();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("checkbox", { name: "Codes to mark (2)" })).toBeInTheDocument();
    expect(picker).toHaveValue("d9");
    expect(cost).toHaveValue("4319.91");
    expect(cost).toHaveFocus();
  });

  it("leaves an open question alone, and is said when it closes", async () => {
    const server = fakeServer({ [READ]: ok({ tyres: [registerTyre({ id: "t1" })] }) });
    const client = testQueryClient();
    renderScreen(undefined, client);
    const question = await askToDispose("SCRAPPED", "sidewall cut");

    server.now(READ, down);
    await act(() => client.refetchQueries());
    await readFailed(client);
    expect(question).toBeInTheDocument();
    expect(screen.queryByText("We could not check the tyres.")).toBeNull();
    await answerWith(question, "Keep it");
    expect(await screen.findByText("We could not check the tyres.")).toBeInTheDocument();
    expect(screen.getByLabelText("Reason for POS1")).toHaveValue("sidewall cut");
  });
});

describe("the register's money bases and absences", () => {
  it("names an estimate, an unknown source and an audit casing value", async () => {
    fakeServer({
      [READ]: ok({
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
    });
    renderScreen();

    const estimate = rowOf((await screen.findAllByRole("rowheader"))[0].textContent ?? "");
    expect(cellUnder(estimate, "Purchase price").textContent).toBe("R1,200.00 estimated");
    const unknown = rowOf("UNK1");
    expect(cellUnder(unknown, "Cost per mm").textContent).toBe("R150.25 source not recorded");
    expect(cellUnder(unknown, "Casing value").textContent).toBe("R800.00 audit valuation");
  });

  it("names a retreaded casing's rate the retread cost, and keeps its price's basis", async () => {
    fakeServer({
      [READ]: ok({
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
    });
    renderScreen();

    await screen.findAllByRole("rowheader");
    const row = rowOf("RET1");
    expect(cellUnder(row, "Purchase price").textContent).toBe("R1,200.00 estimated");
    expect(cellUnder(row, "Cost per mm").textContent).toBe("R150.25 retread cost");
  });

  it("reads an absent figure as not valued, never as a dash", async () => {
    fakeServer({
      [READ]: ok({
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
    });
    renderScreen();

    await screen.findAllByRole("rowheader");
    const row = rowOf("BARE1");
    for (const header of ["Purchase price", "Cost per mm", "Casing value"]) {
      expect(cellUnder(row, header).textContent).toBe("Not valued");
    }
  });

  it("names the state in words and shows the retread count of an unfitted casing", async () => {
    fakeServer({
      [READ]: ok({
        moneyVisible: true,
        tyres: [
          registerTyre({ id: "t1", displayCode: "STK1", state: "IN_STOCK", retreadCount: 2 }),
          registerTyre({ id: "t2", displayCode: "BRK1", state: "AT_BREAKDOWN_SUPPLIER" }),
        ],
      }),
    });
    renderScreen();

    await screen.findAllByRole("rowheader");
    expect(cellUnder(rowOf("STK1"), "State").textContent).toBe("In stock");
    expect(cellUnder(rowOf("STK1"), "Retreads").textContent).toBe("2");
    expect(cellUnder(rowOf("BRK1"), "State").textContent).toBe("At breakdown supplier");
  });
});
