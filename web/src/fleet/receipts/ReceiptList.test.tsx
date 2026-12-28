import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import type { OpenReceipt } from "../../api/receipts";
import type { Money } from "../../api/money";
import { type Answer, fakeServer, held, noContent, ok, refuse } from "../../test/fakeServer";
import { renderWithActor } from "../../test/fixtures";
import { ReceiptList } from "./ReceiptList";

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

async function askToSave(code: string, price: string): Promise<HTMLElement> {
  const row = await rowFor(code);
  await userEvent.click(within(row).getByRole("button", { name: "Record invoice" }));
  await userEvent.type(within(row).getByLabelText("Unit price"), price);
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
    for (const line of [
      "R4,500.00 for each of 2 tyres.",
      "Check that this is the price of one tyre, not the total of the invoice.",
      "The price is then fixed for good. This cannot be undone.",
    ]) {
      expect(within(question).getByText(line)).toBeInTheDocument();
    }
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

  it.each([
    { quantity: 1, inFleet: 1, said: "R4,500.00 for 1 tyre.", check: false },
    {
      quantity: 3,
      inFleet: 2,
      said: "R4,500.00 for each of the 2 tyres still in the fleet, of 3 delivered.",
      check: true,
    },
    {
      quantity: 3,
      inFleet: 1,
      said: "R4,500.00 for the 1 tyre still in the fleet, of 3 delivered.",
      check: true,
    },
    {
      quantity: 3,
      inFleet: 0,
      said: "None of its 3 tyres is still in the fleet, so no tyre gets the price of R4,500.00.",
      check: false,
    },
    {
      quantity: 1,
      inFleet: 0,
      said: "Its tyre is no longer in the fleet, so no tyre gets the price of R4,500.00.",
      check: false,
    },
  ])(
    "the question about an invoice counts the tyres: $said",
    async ({ quantity, inFleet, said, check }) => {
      serve({}, [receipt({ id: "r1", quantity, inFleet })]);
      renderScreen();
      const question = await askToSave("BAC-00010", "4500");
      expect(within(question).getByText(said)).toBeInTheDocument();
      expect(within(question).queryByText(/not the total of the invoice/) !== null).toBe(check);
    },
  );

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
    ["4319.91", "R4,319.91"],
    ["0", "R0.00"],
  ])("the invoice shows and sends a unit price of %s as typed", async (typed, shown) => {
    const server = serve({ [INVOICE]: ok({ priced: 2, leftFleet: 0 }) });
    renderScreen();
    const question = await askToSave("BAC-00010", typed);
    expect(within(question).getByText(`${shown} for each of 2 tyres.`)).toBeInTheDocument();
    await answerSave(question);

    await waitFor(() => expect(server.sent(INVOICE)).toEqual([{ price: typed }]));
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
    expect(dialog).toHaveTextContent("The price stays at R4,319.91.");
    expect(dialog).toHaveTextContent(
      "No invoice can be recorded for it afterwards. This cannot be undone.",
    );
    expect(server.sent(KEEP)).toEqual([]);

    await userEvent.click(within(dialog).getByRole("button", { name: "Keep the estimate" }));

    expect(await screen.findByRole("status")).toHaveTextContent(
      "Estimate kept. This receipt's price is final.",
    );
    expect(server.sent(KEEP)).toEqual([{}]);
  });

  it.each([
    [
      "says the price is for each tyre of several",
      true,
      "The price stays at R4,319.91 for each tyre.",
    ],
    ["says nothing of a price that is hidden", false, null],
  ])("the question to keep an estimate %s", async (_, moneyVisible, said) => {
    const several = receipt({ id: "r2", priceState: "ESTIMATED", unitPrice: "4319.91" as Money });
    serve({}, [several], moneyVisible);
    renderScreen();
    await userEvent.click(await screen.findByRole("button", { name: "Keep the estimate" }));

    const price = within(screen.getByRole("dialog")).queryByText(/The price stays/);
    expect(price?.textContent ?? null).toBe(said);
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

    it("says a refusal inside itself, and opens without it the next time", async () => {
      serve({ [KEEP]: refuse(422, "TY026", "this receipt's price is final") });
      renderScreen();
      const { opener, dialog } = await openKeep();
      await userEvent.click(within(dialog).getByRole("button", { name: "Keep the estimate" }));
      expect(await within(dialog).findByRole("alert")).toHaveTextContent(
        "this receipt's price is final",
      );

      await userEvent.click(within(dialog).getByRole("button", { name: "Go back" }));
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

  it("speaks a refused invoice inside the question, and only once", async () => {
    const words = "this receipt's price is final and does not change";
    serve({ [INVOICE]: refuse(422, "TY026", words) });
    renderScreen();
    const question = await askToSave("BAC-00010", "4500.00");
    await answerSave(question);
    expect(await within(question).findByRole("alert")).toHaveTextContent(words);

    await userEvent.click(within(question).getByRole("button", { name: "Go back" }));
    expect(screen.queryByRole("alert")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Save invoice" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
