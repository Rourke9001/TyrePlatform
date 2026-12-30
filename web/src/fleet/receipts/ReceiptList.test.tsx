import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import type { OpenReceipt } from "../../api/receipts";
import type { Money } from "../../api/money";
import { type Answer, fakeServer, held, noContent, ok, refuse } from "../../test/fakeServer";
import { renderWithActor, testQueryClient } from "../../test/fixtures";
import { keptWhole } from "../../test/keptWhole";
import { said } from "../../test/said";
import { ReceiptList } from "./ReceiptList";
import { readFailed } from "../../test/readFailed";

function receipt(overrides: Partial<OpenReceipt> & { id: string }): OpenReceipt {
  return {
    priceState: "UNPRICED",
    receivedDate: "2026-10-01",
    depotName: "Main yard",
    sizeName: "315/80R22.5",
    brandName: "Dunlop",
    patternName: "SP431",
    quantity: 2,
    inFleet: 2,
    displayCodes: ["BAC-00010", "BAC-00011"],
    unitPrice: null,
    ...overrides,
  };
}

function codesFrom(first: number, quantity: number): string[] {
  return Array.from({ length: quantity }, (_, i) => `BAC-${String(first + i).padStart(5, "0")}`);
}

const OPEN: OpenReceipt[] = [
  receipt({ id: "r1" }),
  receipt({
    id: "r2",
    priceState: "ESTIMATED",
    quantity: 1,
    inFleet: 1,
    displayCodes: ["BAC-00012"],
    unitPrice: "4319.91" as Money,
  }),
];

const SAVE_QUESTION = "Save the invoice for the delivery of 01 Oct 2026?";
const KEEP_QUESTION = "Keep the estimate for the delivery of 01 Oct 2026?";

const PRICE_SHAPE_COPY =
  "Enter the price as digits with a point before the cents, for example 4319.91. Leave out spaces, commas and the currency sign.";

const READ = "GET /api/tyre-receipts/open";
const INVOICE = "POST /api/tyre-receipts/r1/invoice";
const LIST_PRICE = "POST /api/tyre-receipts/r1/list-price";
const KEEP = "POST /api/tyre-receipts/r2/keep-estimate";

function serve(moves: Record<string, Answer> = {}, open = OPEN, moneyVisible = true) {
  return fakeServer({ [READ]: ok({ receipts: open, moneyVisible }), ...moves });
}

function renderScreen() {
  return renderWithActor(<ReceiptList />, {
    capabilities: ["ManageAssets"],
    withRouter: true,
  });
}

async function rowFor(code: string): Promise<HTMLElement> {
  const cell = await screen.findByRole("rowheader", { name: new RegExp(code) });
  const row = cell.closest("tr");
  if (row === null) throw new Error(`no row for ${code}`);
  return row;
}

function answerWith(question: HTMLElement, name: string) {
  return userEvent.click(within(question).getByRole("button", { name }));
}

async function askToSave(
  code: string,
  price: string,
  { number = "", date = "" } = {},
): Promise<HTMLElement> {
  const row = await rowFor(code);
  await userEvent.click(within(row).getByRole("button", { name: "Record invoice" }));
  await userEvent.type(within(row).getByLabelText("Unit price"), price);
  if (number !== "") {
    await userEvent.type(within(row).getByLabelText("Invoice number (optional)"), number);
  }
  if (date !== "") {
    await userEvent.type(within(row).getByLabelText("Invoice date (optional)"), date);
  }
  await userEvent.click(within(row).getByRole("button", { name: "Save invoice" }));
  return screen.getByRole("dialog", { name: SAVE_QUESTION });
}

function answerSave(question: HTMLElement) {
  return userEvent.click(within(question).getByRole("button", { name: "Save invoice" }));
}

describe("open receipts", () => {
  it("lists open receipts with their codes and price", async () => {
    serve();
    renderScreen();

    const unpriced = await rowFor("BAC-00010");
    expect(
      within(unpriced).getByRole("rowheader", { name: "BAC-00010, BAC-00011" }),
    ).toBeInTheDocument();
    expect(within(unpriced).getByRole("cell", { name: "01 Oct 2026" })).toBeInTheDocument();
    expect(within(unpriced).getByRole("cell", { name: "Main yard" })).toBeInTheDocument();
    expect(within(unpriced).getByRole("cell", { name: "Dunlop" })).toBeInTheDocument();
    expect(within(unpriced).getByRole("cell", { name: "Awaiting its price" })).toBeInTheDocument();
    const estimated = await rowFor("BAC-00012");
    expect(within(estimated).getByRole("cell", { name: "R4,319.91" })).toBeInTheDocument();
    expect(
      within(estimated).getByRole("cell", { name: "Price list estimate" }),
    ).toBeInTheDocument();
  });

  it("reads a hidden price as Hidden, and a price nobody has given as Not valued", async () => {
    serve({}, [receipt({ id: "r1" })], false);
    const { unmount } = renderScreen();
    expect(within(await rowFor("BAC-00010")).getByRole("cell", { name: "Hidden" })).toBeVisible();
    unmount();

    serve({}, [receipt({ id: "r1" })]);
    renderScreen();
    expect(
      within(await rowFor("BAC-00010")).getByRole("cell", { name: "Not valued" }),
    ).toBeVisible();
  });

  it("the row header is the row's first cell", async () => {
    serve();
    renderScreen();

    await rowFor("BAC-00010");
    const bodyRows = screen.getAllByRole("row").slice(1);
    expect(bodyRows).toHaveLength(2);
    for (const row of bodyRows) {
      const first = row.firstElementChild;
      expect(first?.tagName).toBe("TH");
      expect(first).toHaveAttribute("scope", "row");
    }
    expect(bodyRows[0]?.firstElementChild).toHaveTextContent("BAC-00010, BAC-00011");
    expect(screen.getAllByRole("columnheader")[0]).toHaveTextContent("Codes");
  });

  it("says that the receipts did not load, and shows them on Try again", async () => {
    const server = serve({ [READ]: refuse(500, "internal", "down") });
    renderScreen();
    expect(await screen.findByRole("alert")).toHaveTextContent("We could not load the receipts.");
    server.now(READ, ok({ receipts: OPEN, moneyVisible: true }));
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await rowFor("BAC-00010")).toBeInTheDocument();
  });

  it("keeps the question and the typed invoice through a refresh that fails", async () => {
    const server = serve();
    const client = testQueryClient();
    renderWithActor(<ReceiptList />, { capabilities: ["ManageAssets"], withRouter: true, client });
    const question = await askToSave("BAC-00010", "4500.00", { number: "INV-7" });

    server.now(READ, refuse(500, "internal", "down"));
    await act(() => client.refetchQueries());
    await readFailed(client);
    expect(screen.queryByText("We could not check the receipts.")).toBeNull();
    await answerWith(question, "Go back");
    expect(await screen.findByText("We could not check the receipts.")).toBeInTheDocument();
    const row = await rowFor("BAC-00010");
    expect(within(row).getByLabelText("Unit price")).toHaveValue("4500.00");
    expect(within(row).getByLabelText("Invoice number (optional)")).toHaveValue("INV-7");
  });

  it.each([
    ["Save invoice", "BAC-00010", (code: string) => askToSave(code, "4500.00")],
    [
      "Keep the estimate",
      "BAC-00012",
      async (code: string) => {
        await answerWith(await rowFor(code), "Keep the estimate");
        return screen.getByRole("dialog");
      },
    ],
  ])(
    "%s asks with what was known at the press, whatever is read behind it",
    async (_, code, ask) => {
      const server = serve();
      const client = testQueryClient();
      renderWithActor(<ReceiptList />, {
        capabilities: ["ManageAssets"],
        withRouter: true,
        client,
      });
      const question = await ask(code);
      const before = question.outerHTML;

      const changed = OPEN.map((r) => ({
        ...r,
        receivedDate: "2026-10-09",
        inFleet: 0,
        unitPrice: "9999.99" as Money,
      }));
      server.now(READ, ok({ receipts: changed, moneyVisible: true }));
      await act(() => client.refetchQueries());
      expect(await screen.findAllByRole("cell", { name: "09 Oct 2026" })).toHaveLength(2);
      expect(question.outerHTML).toBe(before);
    },
  );

  it("says so when no receipt is open", async () => {
    serve({}, []);
    renderScreen();
    expect(await screen.findByText("No receipts are waiting for their price.")).toBeInTheDocument();
  });

  it("IR-UI-009 the first press on Save invoice sends nothing and asks about the delivery by its day", async () => {
    const server = serve({ [INVOICE]: ok({ priced: 2, leftFleet: 0 }) });
    renderScreen();
    const row = await rowFor("BAC-00010");

    await userEvent.click(within(row).getByRole("button", { name: "Record invoice" }));
    await userEvent.type(within(row).getByLabelText("Unit price"), "4500.00");
    await userEvent.type(within(row).getByLabelText("Invoice number (optional)"), "INV-7");
    await userEvent.type(within(row).getByLabelText("Invoice date (optional)"), "2026-10-02");
    await userEvent.click(within(row).getByRole("button", { name: "Save invoice" }));

    const question = screen.getByRole("dialog", { name: SAVE_QUESTION });
    expect(keptWhole(question)).toEqual([
      ...["01 Oct 2026", "BAC-00010", "BAC-00011"],
      ...["INV-7", "02 Oct 2026"],
    ]);
    expect(said(question)).toEqual([
      "R4,500.00 for each of 2 tyres, BAC-00010 to BAC-00011. Check that it is not the invoice's total.",
      "Invoice number INV-7, dated 02 Oct 2026.",
      "This cannot be undone.",
    ]);
    expect(within(question).getByText("R4,500.00 for each of 2 tyres")).toHaveProperty(
      "tagName",
      "STRONG",
    );
    expect(within(question).getByText("This cannot be undone.")).toHaveProperty(
      "tagName",
      "STRONG",
    );
    expect(server.sent(INVOICE)).toEqual([]);

    await answerSave(question);
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Invoice recorded. 2 tyres priced.",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(server.sent(INVOICE)).toEqual([
      { price: "4500.00", invoiceNumber: "INV-7", invoiceDate: "2026-10-02" },
    ]);
    await waitFor(() => expect(server.sent(READ).length).toBeGreaterThan(1));
  });

  it("the question shows an invoice's number without spaces around it, and says which part is missing", async () => {
    serve();
    renderScreen();
    const row = await rowFor("BAC-00010");
    const number = "Invoice number (optional)";
    await answerWith(await askToSave("BAC-00010", "4500"), "Go back");
    await userEvent.type(within(row).getByLabelText(number), "   ");
    await userEvent.click(within(row).getByRole("button", { name: "Save invoice" }));
    const question = screen.getByRole("dialog");
    expect(said(question)[1]).toBe("No invoice number or date.");

    await answerWith(question, "Go back");
    await userEvent.type(within(row).getByLabelText(number), "INV-8 of  May ");
    await userEvent.click(within(row).getByRole("button", { name: "Save invoice" }));
    expect(screen.getByRole("dialog")).toHaveTextContent("Invoice number INV-8 of May, no date.");
    expect(keptWhole(screen.getByRole("dialog"))).toContain("INV-8 of  May");
  });

  const CHECK = "Check that it is not the invoice's total.";

  it.each([
    { quantity: 1, inFleet: 1, says: "R4,500.00 for 1 tyre, BAC-00010." },
    {
      quantity: 4,
      inFleet: 4,
      says: `R4,500.00 for each of 4 tyres, BAC-00010 to BAC-00013. ${CHECK}`,
    },
    {
      quantity: 4,
      inFleet: 3,
      says: `R4,500.00 for each of the 3 tyres still in the fleet, of BAC-00010 to BAC-00013. ${CHECK}`,
    },
    {
      quantity: 4,
      inFleet: 1,
      says: `R4,500.00 for the 1 tyre still in the fleet, of BAC-00010 to BAC-00013. ${CHECK}`,
    },
  ])(
    "the question about an invoice says who gets the price: $quantity received, $inFleet left",
    async ({ quantity, inFleet, says }) => {
      serve({}, [receipt({ id: "r1", quantity, inFleet, displayCodes: codesFrom(10, quantity) })]);
      renderScreen();
      expect(said(await askToSave("BAC-00010", "4500"))[0]).toBe(says);
    },
  );

  it.each([
    {
      quantity: 4,
      number: "INV-7",
      date: "2026-10-02",
      says: [
        "None of BAC-00010 to BAC-00013 is still in the fleet, so the price and the date are not kept.",
        "Invoice number INV-7 is kept, and the delivery is closed.",
        "This cannot be undone.",
      ],
    },
    {
      quantity: 4,
      number: "",
      date: "2026-10-02",
      says: [
        "None of BAC-00010 to BAC-00013 is still in the fleet, so the price and the date are not kept.",
        "The delivery is closed.",
        "This cannot be undone.",
      ],
    },
    {
      quantity: 1,
      number: "INV-7",
      date: "",
      says: [
        "BAC-00010 is no longer in the fleet, so the price is not kept.",
        "Invoice number INV-7 is kept, and the delivery is closed.",
        "This cannot be undone.",
      ],
    },
    {
      quantity: 1,
      number: "",
      date: "",
      says: [
        "BAC-00010 is no longer in the fleet, so the price is not kept.",
        "The delivery is closed.",
        "This cannot be undone.",
      ],
    },
  ])(
    "says what is kept of an invoice when no tyre is left: $quantity received, number $number, date $date",
    async ({ quantity, number, date, says }) => {
      const displayCodes = codesFrom(10, quantity);
      serve({}, [receipt({ id: "r1", quantity, inFleet: 0, displayCodes })]);
      renderScreen();
      expect(said(await askToSave("BAC-00010", "4500", { number, date }))).toEqual(says);
    },
  );

  it("says so when an invoice has a date and no number", async () => {
    serve();
    renderScreen();
    const question = await askToSave("BAC-00010", "4500", { date: "2026-10-02" });
    expect(said(question)[1]).toBe("No invoice number, dated 02 Oct 2026.");
  });

  it("tells two like deliveries of one day apart, in both questions", async () => {
    const like = {
      quantity: 4,
      inFleet: 4,
      priceState: "ESTIMATED" as const,
      unitPrice: "4319.91" as Money,
    };
    serve({}, [
      receipt({ ...like, id: "r1", displayCodes: codesFrom(10, 4) }),
      receipt({ ...like, id: "r2", displayCodes: codesFrom(14, 4) }),
    ]);
    renderScreen();
    for (const [code, names] of [
      ["BAC-00010", "BAC-00010 to BAC-00013"],
      ["BAC-00014", "BAC-00014 to BAC-00017"],
    ]) {
      const invoice = await askToSave(code, "4500");
      expect(invoice).toHaveTextContent(`for each of 4 tyres, ${names}.`);
      await answerWith(invoice, "Go back");
      const row = await rowFor(code);
      await userEvent.click(within(row).getByRole("button", { name: "Record invoice" }));
      await userEvent.click(within(row).getByRole("button", { name: "Keep the estimate" }));
      const estimate = screen.getByRole("dialog", { name: KEEP_QUESTION });
      expect(estimate).toHaveTextContent(`R4,319.91 a tyre, ${names}.`);
      await answerWith(estimate, "Go back");
    }
  });

  it("keeps the invoice as typed on Go back, and gives the button its focus", async () => {
    const server = serve({ [INVOICE]: noContent });
    renderScreen();
    const question = await askToSave("BAC-00010", "4500");
    await userEvent.click(within(question).getByRole("button", { name: "Go back" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByLabelText("Unit price")).toHaveValue("4500");
    expect(screen.getByRole("button", { name: "Save invoice" })).toHaveFocus();
    expect(server.sent(INVOICE)).toEqual([]);
  });

  it("sends one invoice for a double press, and stays open while it saves", async () => {
    const server = serve({ [INVOICE]: held().answer });
    renderScreen();
    const question = await askToSave("BAC-00010", "4500");
    await userEvent.dblClick(within(question).getByRole("button", { name: "Save invoice" }));
    await userEvent.keyboard("{Escape}");
    expect(question).toBeInTheDocument();
    expect(server.sent(INVOICE)).toHaveLength(1);
  });

  it.each(["4,319.91", "4319.919"])(
    "the invoice refuses a unit price of %s in place",
    async (typed) => {
      const server = serve({ [INVOICE]: ok({ priced: 2, leftFleet: 0 }) });
      renderScreen();
      const row = await rowFor("BAC-00010");

      await userEvent.click(within(row).getByRole("button", { name: "Record invoice" }));
      const price = within(row).getByLabelText("Unit price");
      await userEvent.type(price, typed);
      await userEvent.click(within(row).getByRole("button", { name: "Save invoice" }));

      expect(screen.queryByRole("dialog")).toBeNull();
      expect(server.sent(INVOICE)).toEqual([]);
      expect(price).toHaveAttribute("aria-invalid", "true");
      expect(price).toHaveAccessibleDescription(expect.stringContaining(PRICE_SHAPE_COPY));
      expect(price).toHaveFocus();
    },
  );

  it.each([
    ["4319.91", "R4,319.91", "4319.91"],
    ["0", "R0.00", "0"],
    ["000004500", "R4,500.00", "4500"],
    ["00.50", "R0.50", "0.50"],
  ])("the invoice typed as %s is shown as %s and sent as %s", async (typed, shown, sent) => {
    const server = serve({ [INVOICE]: ok({ priced: 2, leftFleet: 0 }) });
    renderScreen();
    const question = await askToSave("BAC-00010", typed);
    expect(question).toHaveTextContent(`${shown} for each of 2 tyres,`);
    await answerSave(question);

    await waitFor(() => expect(server.sent(INVOICE)).toEqual([{ price: sent }]));
  });

  it("apply list price is offered only for an unpriced receipt", async () => {
    const server = serve({ [LIST_PRICE]: ok({ priced: 1, leftFleet: 1 }) });
    renderScreen();
    const estimated = await rowFor("BAC-00012");
    expect(
      within(estimated).queryByRole("button", { name: "Apply list price" }),
    ).not.toBeInTheDocument();
    const unpriced = await rowFor("BAC-00010");

    await userEvent.click(within(unpriced).getByRole("button", { name: "Apply list price" }));

    expect(await screen.findByRole("status")).toHaveTextContent(
      "List price applied. 1 tyre priced. 1 tyre has left the fleet and keeps what it had.",
    );
    expect(server.sent(LIST_PRICE)).toEqual([{}]);
  });

  it("IR-UI-009 keeping the estimate asks first, by the day of the delivery", async () => {
    const server = serve({ [KEEP]: noContent });
    renderScreen();
    const unpriced = await rowFor("BAC-00010");
    expect(
      within(unpriced).queryByRole("button", { name: "Keep the estimate" }),
    ).not.toBeInTheDocument();
    const estimated = await rowFor("BAC-00012");

    await userEvent.click(within(estimated).getByRole("button", { name: "Keep the estimate" }));
    const dialog = screen.getByRole("dialog", { name: KEEP_QUESTION });
    expect(keptWhole(dialog)).toEqual(["01 Oct 2026", "BAC-00012"]);
    expect(said(dialog)).toEqual([
      "R4,319.91 a tyre, BAC-00012.",
      "No invoice can be recorded afterwards.",
      "This cannot be undone.",
    ]);
    expect(within(dialog).getByText("This cannot be undone.")).toHaveProperty("tagName", "STRONG");
    expect(server.sent(KEEP)).toEqual([]);

    await userEvent.click(within(dialog).getByRole("button", { name: "Keep the estimate" }));

    expect(await screen.findByRole("status")).toHaveTextContent(
      "Estimate kept. This receipt's price is final.",
    );
    expect(server.sent(KEEP)).toEqual([{}]);
  });

  const ESTIMATE = "4319.91" as Money;

  it.each([
    {
      names: "the price and every tyre",
      inFleet: 4,
      unitPrice: ESTIMATE,
      says: "R4,319.91 a tyre, BAC-00010 to BAC-00013.",
    },
    {
      names: "no price for a tyre that has left",
      inFleet: 3,
      unitPrice: ESTIMATE,
      says: "R4,319.91 for each of the 3 tyres still in the fleet, of BAC-00010 to BAC-00013.",
    },
    {
      names: "no price when every tyre has left",
      inFleet: 0,
      unitPrice: ESTIMATE,
      says: "None of BAC-00010 to BAC-00013 is still in the fleet.",
    },
    {
      names: "the tyres alone where the price is hidden",
      inFleet: 4,
      unitPrice: null,
      says: "The estimate stays for BAC-00010 to BAC-00013.",
    },
    {
      names: "the tyres that are left where the price is hidden",
      inFleet: 3,
      unitPrice: null,
      says: "The estimate stays for each of the 3 tyres still in the fleet, of BAC-00010 to BAC-00013.",
    },
  ])("the question to keep an estimate names $names", async ({ inFleet, unitPrice, says }) => {
    const displayCodes = codesFrom(10, 4);
    const priceState = "ESTIMATED";
    serve(
      {},
      [receipt({ id: "r2", priceState, unitPrice, quantity: 4, inFleet, displayCodes })],
      unitPrice !== null,
    );
    renderScreen();
    await userEvent.click(await screen.findByRole("button", { name: "Keep the estimate" }));
    expect(said(screen.getByRole("dialog"))[0]).toBe(says);
  });

  describe("the keep dialog", () => {
    async function openKeep() {
      const estimated = await rowFor("BAC-00012");
      const opener = within(estimated).getByRole("button", { name: "Keep the estimate" });
      await userEvent.click(opener);
      const dialog = screen.getByRole("dialog", { name: KEEP_QUESTION });
      return { opener, dialog };
    }

    it.each([
      ["Escape", () => userEvent.keyboard("{Escape}")],
      ["Close", () => userEvent.click(screen.getByRole("button", { name: "Close" }))],
      ["Go back", () => userEvent.click(screen.getByRole("button", { name: "Go back" }))],
    ])("closes on %s and returns focus to its opener", async (_name, dismiss) => {
      serve();
      renderScreen();
      const { opener } = await openKeep();
      await dismiss();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(opener).toHaveFocus();
    });

    it("says a refusal inside itself, then in the row, and opens without it the next time", async () => {
      serve({ [KEEP]: refuse(422, "TY026", "this receipt's price is final") });
      renderScreen();
      const { opener, dialog } = await openKeep();
      await userEvent.click(within(dialog).getByRole("button", { name: "Keep the estimate" }));
      expect(await within(dialog).findByRole("alert")).toHaveTextContent(
        "this receipt's price is final",
      );

      await userEvent.click(within(dialog).getByRole("button", { name: "Go back" }));
      expect(within(opener.closest("tr")!).getByRole("alert")).toHaveTextContent(
        "this receipt's price is final",
      );
      await userEvent.click(opener);
      expect(screen.getByRole("dialog")).toBeInTheDocument();
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("stays open while the write is pending", async () => {
      const reply = held();
      const server = serve({ [KEEP]: reply.answer });
      renderScreen();
      const { dialog } = await openKeep();
      await userEvent.click(within(dialog).getByRole("button", { name: "Keep the estimate" }));
      await waitFor(() => expect(server.sent(KEEP)).toHaveLength(1));

      await userEvent.keyboard("{Escape}");
      expect(screen.getByRole("dialog")).toBeInTheDocument();

      reply.settle(noContent);
      expect(await screen.findByRole("status")).toBeInTheDocument();
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  it("a move that priced no tyre says so", async () => {
    serve({ "POST /api/tyre-receipts/r2/invoice": ok({ priced: 0, leftFleet: 1 }) });
    renderScreen();
    await answerSave(await askToSave("BAC-00012", "4500.00"));

    expect(await screen.findByRole("status")).toHaveTextContent(
      "Invoice recorded. No tyre on this receipt is still in the fleet, so none was priced.",
    );
  });

  it("speaks a refused invoice inside the question, and then beside the form until it is sent again", async () => {
    const words = "this receipt's price is final and does not change";
    serve({ [INVOICE]: refuse(422, "TY026", words) });
    renderScreen();
    const question = await askToSave("BAC-00010", "4500.00");
    await answerSave(question);
    expect(await within(question).findByRole("alert")).toHaveTextContent(words);

    await userEvent.click(within(question).getByRole("button", { name: "Go back" }));
    expect(screen.getByRole("alert")).toHaveTextContent(words);
    await userEvent.click(screen.getByRole("button", { name: "Save invoice" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
