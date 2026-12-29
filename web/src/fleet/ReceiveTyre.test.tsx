import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TyreCatalogue } from "../api/catalogue";
import { me, renderWithActor, requestedUrl, respond, testQueryClient } from "../test/fixtures";
import { officeQueryClient } from "../api/queryClient";
import { offTheNetwork, withoutSignal } from "../test/withoutSignal";
import { ReceiveTyre } from "./ReceiveTyre";

const CATALOGUE: TyreCatalogue = {
  sizes: [
    { id: "s10", name: "SZ10", platformCatalogueId: null },
    { id: "s2", name: "SZ2", platformCatalogueId: null },
  ],
  brands: [
    { id: "b1", name: "Dunlop", platformCatalogueId: null },
    { id: "b2", name: "Apollo", platformCatalogueId: null },
  ],
  patterns: [
    { id: "p1", name: "SP431", brandId: "b1", appliesTo: "NEW", platformCatalogueId: null },
    { id: "p2", name: "All Position", brandId: null, appliesTo: "BOTH", platformCatalogueId: null },
    { id: "p3", name: "Recap", brandId: null, appliesTo: "RETREAD", platformCatalogueId: null },
    { id: "p4", name: "Haul", brandId: "b2", appliesTo: "NEW", platformCatalogueId: null },
  ],
};

type Reply = () => Response;

const PRICE_SHAPE_COPY =
  "Enter the price as digits with a point before the cents, for example 4319.91. Leave out spaces, commas and the currency sign.";

const noEstimate: Reply = () => respond(200, { estimate: null });

function listed(price: string, from = "2026-06-01", brandSpecific = true): Reply {
  return () =>
    respond(200, { estimate: { typicalPrice: price, effectiveFrom: from, brandSpecific } });
}

function mockApi({
  catalogue = () => respond(200, CATALOGUE),
  depots = () => respond(200, []),
  receives = [],
  estimates = [],
}: {
  catalogue?: Reply | null;
  depots?: Reply;
  receives?: Reply[];
  estimates?: (Reply | null)[];
} = {}) {
  const queue = [...receives];
  const estimateQueue = [...estimates];
  vi.mocked(fetch).mockImplementation((input: RequestInfo | URL) => {
    const url = requestedUrl(input);
    if (url === "/api/tyre-catalogue") {
      return catalogue === null
        ? new Promise<Response>(() => undefined)
        : Promise.resolve(catalogue());
    }
    if (url === "/api/depots") return Promise.resolve(depots());
    if (url.startsWith("/api/tyre-price-estimate")) {
      const reply = estimateQueue.length > 1 ? estimateQueue.shift() : estimateQueue[0];
      if (reply === null) return new Promise<Response>(() => undefined);
      return Promise.resolve((reply ?? noEstimate)());
    }
    const reply = queue.shift();
    if (url === "/api/tyres" && reply !== undefined) return Promise.resolve(reply());
    return Promise.reject(new Error(`unexpected request to ${url}`));
  });
}

function receivedBodies(): Record<string, unknown>[] {
  return vi
    .mocked(fetch)
    .mock.calls.filter(([, init]) => init?.method === "POST")
    .map(([, init]) => {
      if (typeof init?.body !== "string") throw new Error("a POST did not send a string body");
      const body: unknown = JSON.parse(init.body);
      if (typeof body !== "object" || body === null)
        throw new Error("a POST body is not an object");
      return body as Record<string, unknown>;
    });
}

function estimateUrls(): string[] {
  return vi
    .mocked(fetch)
    .mock.calls.map(([input]) => requestedUrl(input))
    .filter((u) => u.startsWith("/api/tyre-price-estimate"));
}

function minted(...codes: string[]): Reply {
  return () =>
    respond(201, { tyres: codes.map((code, i) => ({ id: `t${i}`, displayCode: code })) });
}

function renderScreen(policy = "FREE", depots: string[] = [], client = testQueryClient()) {
  const actor = me({
    displayName: "Controller",
    capabilities: ["ManageAssets"],
    displayCodePolicy: policy,
    depots,
  });
  return renderWithActor(<ReceiveTyre />, { actor, withRouter: true, client });
}

async function chooseEntries({ size = "s2", pattern = "p1", tread = "25.0" } = {}) {
  const sizeSelect = await screen.findByLabelText(/^size$/i);
  if (size !== "") await userEvent.selectOptions(sizeSelect, size);
  if (pattern !== "") await userEvent.selectOptions(screen.getByLabelText(/^pattern$/i), pattern);
  if (tread !== "") await userEvent.type(screen.getByLabelText(/new tread/i), tread);
}

async function submit() {
  await userEvent.click(screen.getByRole("button", { name: /receive/i }));
}

async function forceSubmit(container: HTMLElement) {
  const form = container.querySelector("form");
  if (form === null) throw new Error("expected a form element");
  fireEvent.submit(form);
  await new Promise((resolve) => setTimeout(resolve, 0));
}

function optionNames(select: HTMLElement): (string | null)[] {
  return within(select)
    .getAllByRole("option")
    .map((o) => o.textContent);
}

describe("receiving tyres into the fleet", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    mockApi();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("hides the code field, bounds the quantity 1-200 defaulting to 1, and names the sidewall step under GENERATED", async () => {
    renderScreen("GENERATED");

    expect(screen.queryByLabelText(/display code/i)).not.toBeInTheDocument();
    const quantity = screen.getByLabelText(/quantity/i);
    expect(quantity).toHaveAttribute("min", "1");
    expect(quantity).toHaveAttribute("max", "200");
    expect(quantity).toHaveValue(1);
    expect(
      screen.getByText(
        /the platform assigns the next code.*mark the sidewall with the code shown after saving/i,
      ),
    ).toBeInTheDocument();
    await screen.findByLabelText(/^size$/i);
  });

  it("requires the code field and offers no quantity field under FREE", async () => {
    renderScreen("FREE");

    expect(screen.getByLabelText(/display code/i)).toBeRequired();
    expect(screen.queryByLabelText(/quantity/i)).not.toBeInTheDocument();
    await screen.findByLabelText(/^size$/i);
  });

  it("never posts with an empty code under FREE, guarding independently of the required attribute", async () => {
    const { container } = renderScreen("FREE");
    await chooseEntries();

    await forceSubmit(container);

    expect(receivedBodies()).toHaveLength(0);
  });

  it("says so at once without signal, and receives nothing when the signal returns", async () => {
    mockApi({
      receives: [
        () => {
          throw new TypeError("Failed to fetch");
        },
      ],
    });
    renderScreen("GENERATED");
    await chooseEntries();
    await waitFor(() => expect(screen.getByRole("button", { name: "Receive" })).toBeEnabled());

    await withoutSignal(async () => {
      await submit();
      expect(await screen.findByText(/could not be received/i)).toBeInTheDocument();
    });

    await userEvent.type(screen.getByLabelText(/new tread/i), "0");
    expect(screen.getByRole("button", { name: "Receive" })).toBeEnabled();
    expect(receivedBodies()).toHaveLength(1);
  });

  it("lists sizes and brands in natural order whatever order the server sends", async () => {
    renderScreen("GENERATED");

    expect(optionNames(await screen.findByLabelText(/^size$/i))).toEqual([
      "Choose a size",
      "SZ2",
      "SZ10",
    ]);
    expect(optionNames(screen.getByLabelText(/^brand$/i))).toEqual([
      "No brand chosen",
      "Apollo",
      "Dunlop",
    ]);
  });

  it("offers only new-tyre patterns, narrowed by a chosen brand to its own and the unbranded ones", async () => {
    renderScreen("GENERATED");

    const pattern = await screen.findByLabelText(/^pattern$/i);
    expect(optionNames(pattern)).toEqual(["Choose a pattern", "All Position", "Haul", "SP431"]);
    await userEvent.selectOptions(screen.getByLabelText(/^brand$/i), "b2");
    expect(optionNames(screen.getByLabelText(/^pattern$/i))).toEqual([
      "Choose a pattern",
      "All Position",
      "Haul",
    ]);
  });

  it("sets the brand from a branded pattern, and clears that pattern when the brand moves to another", async () => {
    const { container } = renderScreen("GENERATED");

    await userEvent.selectOptions(await screen.findByLabelText(/^pattern$/i), "p1");
    expect(screen.getByLabelText(/^brand$/i)).toHaveValue("b1");
    await userEvent.selectOptions(screen.getByLabelText(/^brand$/i), "b2");
    await userEvent.selectOptions(screen.getByLabelText(/^size$/i), "s2");
    await userEvent.type(screen.getByLabelText(/new tread/i), "25.0");

    await forceSubmit(container);

    expect(receivedBodies()).toHaveLength(0);
  });

  it("moves focus to the misshapen tread when Receive is pressed", async () => {
    renderScreen("GENERATED");
    await chooseEntries({ tread: "abc" });

    await userEvent.click(screen.getByRole("button", { name: "Receive" }));

    expect(screen.getByLabelText(/new tread/i)).toHaveFocus();
    expect(receivedBodies()).toHaveLength(0);
  });

  it("names a whitespace-only tread as misshapen and moves focus to it on Receive", async () => {
    renderScreen("GENERATED");
    await chooseEntries({ tread: "   " });

    await userEvent.click(screen.getByRole("button", { name: "Receive" }));

    expect(screen.getByText(/at most three digits and one decimal place/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/new tread/i)).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText(/new tread/i)).toHaveFocus();
    expect(receivedBodies()).toHaveLength(0);
  });

  it("clearing the brand clears a branded pattern, and an unbranded pattern survives a brand change", async () => {
    renderScreen("GENERATED");

    await userEvent.selectOptions(await screen.findByLabelText(/^pattern$/i), "p1");
    await userEvent.selectOptions(screen.getByLabelText(/^brand$/i), "");
    expect(screen.getByLabelText(/^pattern$/i)).toHaveValue("");

    await userEvent.selectOptions(screen.getByLabelText(/^pattern$/i), "p2");
    await userEvent.selectOptions(screen.getByLabelText(/^brand$/i), "b2");
    expect(screen.getByLabelText(/^pattern$/i)).toHaveValue("p2");
  });

  it("clears a brand filled in from a pattern when an unbranded pattern replaces it, and sends none", async () => {
    mockApi({ receives: [minted("TP-00042")] });
    renderScreen("GENERATED");

    await userEvent.selectOptions(await screen.findByLabelText(/^pattern$/i), "p1");
    expect(screen.getByLabelText(/^brand$/i)).toHaveValue("b1");
    await userEvent.selectOptions(screen.getByLabelText(/^pattern$/i), "p2");
    expect(screen.getByLabelText(/^brand$/i)).toHaveValue("");
    expect(optionNames(screen.getByLabelText(/^pattern$/i))).toContain("Haul");

    await chooseEntries({ pattern: "" });
    await submit();
    await screen.findByRole("status");

    expect(receivedBodies()[0]).toMatchObject({ patternId: "p2" });
    expect(receivedBodies()[0]).not.toHaveProperty("brandId");
  });

  it("clears a brand filled in from a pattern when the pattern is set back to none", async () => {
    renderScreen("GENERATED");

    await userEvent.selectOptions(await screen.findByLabelText(/^pattern$/i), "p1");
    await userEvent.selectOptions(screen.getByLabelText(/^pattern$/i), "");

    expect(screen.getByLabelText(/^brand$/i)).toHaveValue("");
  });

  it("keeps a brand the user chose when its pattern gives way to an unbranded one or none", async () => {
    renderScreen("GENERATED");

    await userEvent.selectOptions(await screen.findByLabelText(/^brand$/i), "b1");
    await userEvent.selectOptions(screen.getByLabelText(/^pattern$/i), "p1");
    await userEvent.selectOptions(screen.getByLabelText(/^pattern$/i), "p2");
    expect(screen.getByLabelText(/^brand$/i)).toHaveValue("b1");
    await userEvent.selectOptions(screen.getByLabelText(/^pattern$/i), "");
    expect(screen.getByLabelText(/^brand$/i)).toHaveValue("b1");
  });

  it.each([
    { missing: "a size", entries: { size: "" } },
    { missing: "a pattern", entries: { pattern: "" } },
    { missing: "a new tread", entries: { tread: "" } },
  ])("never posts without $missing", async ({ entries }) => {
    const { container } = renderScreen("GENERATED");
    await chooseEntries(entries);

    await forceSubmit(container);

    expect(receivedBodies()).toHaveLength(0);
  });

  it.each(["25.55", "abc", "2 5", "1234"])(
    "refuses a new tread of %s inline, before any submit",
    async (tread) => {
      const { container } = renderScreen("GENERATED");
      await chooseEntries({ tread });

      expect(screen.getByLabelText(/new tread/i)).toHaveAttribute("aria-invalid", "true");
      expect(screen.getByText(/at most three digits and one decimal place/i)).toBeInTheDocument();
      await forceSubmit(container);
      expect(receivedBodies()).toHaveLength(0);
    },
  );

  it("hints at the awaiting-cost queue while the price is blank and offers no cost source to choose", async () => {
    renderScreen("FREE");

    expect(screen.getByText(/awaiting-cost queue/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/cost source/i)).not.toBeInTheDocument();
    await screen.findByLabelText(/^size$/i);
  });

  it("the price list estimate pre-fills, is labelled, and is sent as an estimate", async () => {
    mockApi({ estimates: [listed("4319.91")], receives: [minted("TYRE1")] });
    renderScreen("FREE");
    await userEvent.type(screen.getByLabelText(/display code/i), "TYRE1");
    await chooseEntries();

    await waitFor(() => expect(screen.getByLabelText(/unit price/i)).toHaveValue("4319.91"));
    expect(
      screen.getByText("Price list estimate for this size and brand, effective 01 Jun 2026"),
    ).toBeInTheDocument();
    await submit();
    await screen.findByRole("status");

    expect(receivedBodies()[0]).toMatchObject({
      purchasePrice: "4319.91",
      costSource: "PRICE_LIST_ESTIMATE",
    });
    expect(receivedBodies()[0]).not.toHaveProperty("invoiceNumber");
  });

  it("names a size-only estimate as any brand's", async () => {
    mockApi({ estimates: [listed("3500.00", "2026-09-01", false)] });
    renderScreen("FREE");
    await chooseEntries();

    expect(
      await screen.findByText(
        /^Price list estimate for this size, any brand, effective 01 Sept? 2026$/,
      ),
    ).toBeInTheDocument();
  });

  it("editing the price makes it an invoice price", async () => {
    mockApi({ estimates: [listed("4319.91")], receives: [minted("TYRE1")] });
    renderScreen("FREE");
    await userEvent.type(screen.getByLabelText(/display code/i), "TYRE1");
    await chooseEntries();
    const price = screen.getByLabelText(/unit price/i);
    await waitFor(() => expect(price).toHaveValue("4319.91"));

    await userEvent.clear(price);
    await userEvent.type(price, "4500.00");

    expect(
      screen.getByText("This is an invoice price, not the price list estimate of R4,319.91."),
    ).toBeInTheDocument();
    await submit();
    await screen.findByRole("status");
    expect(receivedBodies()[0]).toMatchObject({
      purchasePrice: "4500.00",
      costSource: "INVOICE",
    });
  });

  it.each([
    ["size", /^size$/i, "s10", "p1"],
    ["pattern", /^pattern$/i, "p2", "p1"],
    ["brand", /^brand$/i, "b2", "p2"],
  ])(
    "a change of %s drops a typed price and follows the new estimate",
    async (_, label, value, pattern) => {
      mockApi({ estimates: [listed("4319.91"), listed("3000.00", "2026-01-01", false)] });
      renderScreen("FREE");
      await chooseEntries({ pattern });
      const price = screen.getByLabelText(/unit price/i);
      await waitFor(() => expect(price).toHaveValue("4319.91"));
      await userEvent.clear(price);
      await userEvent.type(price, "4500.00");
      expect(screen.getByLabelText(/invoice number/i)).toBeInTheDocument();

      await userEvent.selectOptions(screen.getByLabelText(label), value);

      await waitFor(() => expect(screen.getByLabelText(/unit price/i)).toHaveValue("3000.00"));
      expect(screen.queryByText(/this is an invoice price/i)).not.toBeInTheDocument();
      expect(screen.queryByLabelText(/invoice number/i)).not.toBeInTheDocument();
    },
  );

  it("an invoice price offers the invoice number", async () => {
    mockApi({ receives: [minted("TYRE1")] });
    renderScreen("FREE");
    await userEvent.type(screen.getByLabelText(/display code/i), "TYRE1");
    await chooseEntries();
    expect(screen.queryByLabelText(/invoice number/i)).not.toBeInTheDocument();

    await userEvent.type(screen.getByLabelText(/unit price/i), "4500.00");
    expect(screen.getByText("This is an invoice price.")).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText(/invoice number/i), "INV-7");
    await submit();
    await screen.findByRole("status");

    expect(receivedBodies()[0]).toMatchObject({
      purchasePrice: "4500.00",
      costSource: "INVOICE",
      invoiceNumber: "INV-7",
    });
  });

  it("a cleared price drops the invoice number", async () => {
    mockApi({ receives: [minted("TYRE1")] });
    renderScreen("FREE");
    await userEvent.type(screen.getByLabelText(/display code/i), "TYRE1");
    await chooseEntries();
    await userEvent.type(screen.getByLabelText(/unit price/i), "4500.00");
    await userEvent.type(screen.getByLabelText(/invoice number/i), "INV-1");
    await userEvent.clear(screen.getByLabelText(/unit price/i));
    expect(screen.queryByLabelText(/invoice number/i)).not.toBeInTheDocument();
    await submit();
    await screen.findByRole("status");

    expect(receivedBodies()[0]).not.toHaveProperty("purchasePrice");
    expect(receivedBodies()[0]).not.toHaveProperty("costSource");
    expect(receivedBodies()[0]).not.toHaveProperty("invoiceNumber");
  });

  it("a failed estimate read is shown, not read as no estimate", async () => {
    mockApi({
      estimates: [() => respond(500, { code: "internal", message: "no" })],
      receives: [minted("TYRE1")],
    });
    const { container } = renderScreen("FREE");
    await userEvent.type(screen.getByLabelText(/display code/i), "TYRE1");
    await chooseEntries();

    expect(await screen.findByText("We could not check the list price.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(
      screen.getByText("Type the invoice price to receive these tyres without the list price."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^receive$/i })).toBeDisabled();
    await forceSubmit(container);
    expect(receivedBodies()).toHaveLength(0);

    await userEvent.type(screen.getByLabelText(/unit price/i), "4500.00");
    expect(screen.getByRole("button", { name: /^receive$/i })).toBeEnabled();
    await submit();
    await screen.findByRole("status");
    expect(receivedBodies()[0]).toMatchObject({
      purchasePrice: "4500.00",
      costSource: "INVOICE",
    });
  });

  it("clearing the price leaves the tyres awaiting cost", async () => {
    mockApi({ estimates: [listed("4319.91")], receives: [minted("TYRE1")] });
    renderScreen("FREE");
    await userEvent.type(screen.getByLabelText(/display code/i), "TYRE1");
    await chooseEntries();
    const price = screen.getByLabelText(/unit price/i);
    await waitFor(() => expect(price).toHaveValue("4319.91"));

    await userEvent.clear(price);
    expect(screen.getByText(/awaiting-cost queue/i)).toBeInTheDocument();
    await submit();
    await screen.findByRole("status");

    expect(receivedBodies()[0]).not.toHaveProperty("purchasePrice");
    expect(receivedBodies()[0]).not.toHaveProperty("costSource");
  });

  it("no estimate leaves the price empty", async () => {
    mockApi({ receives: [minted("TYRE1")] });
    renderScreen("FREE");
    await userEvent.type(screen.getByLabelText(/display code/i), "TYRE1");
    await chooseEntries();
    await waitFor(() => expect(estimateUrls()).toHaveLength(1));

    expect(screen.getByLabelText(/unit price/i)).toHaveValue("");
    expect(screen.getByText(/awaiting-cost queue/i)).toBeInTheDocument();
    await submit();
    await screen.findByRole("status");
    expect(receivedBodies()[0]).not.toHaveProperty("purchasePrice");
  });

  it("a change of received date re-reads the estimate", async () => {
    mockApi({
      estimates: [listed("4319.91"), listed("3000.00", "2026-01-01", false)],
    });
    renderScreen("FREE");
    await chooseEntries();
    await waitFor(() => expect(screen.getByLabelText(/unit price/i)).toHaveValue("4319.91"));
    expect(estimateUrls()[0]).not.toContain("receivedDate");

    fireEvent.change(screen.getByLabelText(/received date/i), {
      target: { value: "2026-03-01" },
    });

    await waitFor(() => expect(screen.getByLabelText(/unit price/i)).toHaveValue("3000.00"));
    expect(estimateUrls()[1]).toContain("receivedDate=2026-03-01");
  });

  it("submit waits for an estimate read in flight", async () => {
    mockApi({ estimates: [null] });
    const { container } = renderScreen("FREE");
    await userEvent.type(screen.getByLabelText(/display code/i), "TYRE1");
    await chooseEntries();
    await waitFor(() => expect(estimateUrls()).toHaveLength(1));

    expect(screen.getByRole("button", { name: /^receive$/i })).toBeDisabled();
    await forceSubmit(container);
    expect(receivedBodies()).toHaveLength(0);
  });

  it("a refused receive re-reads the estimate", async () => {
    mockApi({
      estimates: [listed("4319.91"), listed("4500.00")],
      receives: [
        () =>
          respond(422, {
            code: "TY011",
            message:
              "the price list estimate for this size and brand on 2026-10-21 is 4500.00; a price list estimate is received at that figure, and any other figure is an invoice price",
          }),
      ],
    });
    renderScreen("FREE");
    await userEvent.type(screen.getByLabelText(/display code/i), "TYRE1");
    await chooseEntries();
    await waitFor(() => expect(screen.getByLabelText(/unit price/i)).toHaveValue("4319.91"));
    await submit();

    expect(await screen.findByRole("alert")).toHaveTextContent(/is 4500\.00/);
    await waitFor(() => expect(screen.getByLabelText(/unit price/i)).toHaveValue("4500.00"));
    expect(estimateUrls()).toHaveLength(2);
  });

  it("holds Receive back on an old price while it is read again", async () => {
    mockApi({ estimates: [listed("4319.91"), null] });
    const client = testQueryClient();
    renderScreen("FREE", [], client);
    await chooseEntries();
    await waitFor(() => expect(screen.getByLabelText(/unit price/i)).toHaveValue("4319.91"));
    expect(screen.getByRole("button", { name: /^receive$/i })).toBeEnabled();
    act(() => void client.refetchQueries({ queryKey: ["price-estimate"] }));
    await waitFor(() => expect(screen.getByRole("button", { name: /^receive$/i })).toBeDisabled());
    expect(screen.getByLabelText(/unit price/i)).toHaveValue("4319.91");
  });

  it("takes an old price away when it was refused and cannot be read again", async () => {
    mockApi({
      estimates: [listed("4319.91"), () => respond(500, { code: "internal", message: "no" })],
      receives: [() => respond(422, { code: "TY011", message: "the estimate is 4500.00" })],
    });
    renderScreen("FREE");
    await userEvent.type(screen.getByLabelText(/display code/i), "TYRE1");
    await chooseEntries();
    await waitFor(() => expect(screen.getByLabelText(/unit price/i)).toHaveValue("4319.91"));
    await submit();

    expect(await screen.findByText("We could not check the list price.")).toBeInTheDocument();
    expect(screen.getByLabelText(/unit price/i)).toHaveValue("");
    expect(screen.getByRole("button", { name: /^receive$/i })).toBeDisabled();
  });

  it("never takes an old price for today's while there is no signal to ask for it", async () => {
    mockApi({ estimates: [listed("4319.91")], receives: [minted("TYRE1")] });
    const { container } = renderScreen("FREE", [], officeQueryClient());
    await userEvent.type(screen.getByLabelText(/display code/i), "TYRE1");
    await chooseEntries();
    await waitFor(() => expect(screen.getByLabelText(/unit price/i)).toHaveValue("4319.91"));
    await offTheNetwork(async () => {
      await userEvent.selectOptions(screen.getByLabelText(/^size$/i), "s10");
      await userEvent.selectOptions(screen.getByLabelText(/^size$/i), "s2");
      await new Promise((r) => setTimeout(r, 50));
      expect(screen.getByRole("button", { name: /^receive$/i })).toBeDisabled();
      await forceSubmit(container);
    });
    expect(receivedBodies()).toHaveLength(0);
  });

  it("keeps the focus on the pattern while its price is read, and says so at the price", async () => {
    mockApi({ estimates: [null] });
    renderScreen("FREE");
    await userEvent.selectOptions(await screen.findByLabelText(/^size$/i), "s2");
    expect(screen.queryByText("Loading the list price…")).toBeNull();
    const pattern = screen.getByLabelText(/^pattern$/i);
    pattern.focus();
    fireEvent.change(pattern, { target: { value: "p1" } });
    const loading = await screen.findByText("Loading the list price…");
    expect(loading.parentElement).toContainElement(screen.getByLabelText(/unit price/i));
    expect(screen.getByLabelText(/^pattern$/i)).toBe(pattern);
    expect(pattern).toHaveFocus();
    expect(pattern).toHaveValue("p1");
  });

  it("keeps everything typed and chosen through a refresh that fails, with one notice", async () => {
    mockApi({
      depots: () => respond(200, [{ id: "d1", name: "Johannesburg", type: "DEPOT" }]),
    });
    const client = testQueryClient();
    renderScreen("FREE", [], client);
    await userEvent.type(screen.getByLabelText(/display code/i), "TYRE1");
    await chooseEntries();
    await userEvent.selectOptions(await screen.findByLabelText(/^depot$/i), "d1");
    await userEvent.type(screen.getByLabelText(/unit price/i), "4500.00");

    const down = () => respond(500, { code: "internal", message: "no" });
    mockApi({ catalogue: down, depots: down });
    await act(() => client.refetchQueries());
    expect(
      await screen.findByText("We could not check the tyre catalogue and the depots."),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    for (const [label, value] of [
      [/display code/i, "TYRE1"],
      [/^size$/i, "s2"],
      [/^pattern$/i, "p1"],
      [/new tread/i, "25.0"],
      [/^depot$/i, "d1"],
      [/unit price/i, "4500.00"],
    ] as const) {
      expect(screen.getByLabelText(label)).toHaveValue(value);
    }
    expect(screen.getByRole("button", { name: /^receive$/i })).toBeEnabled();
  });

  it("keeps a brand that has left the catalogue since it was chosen, and sends it for the server to refuse", async () => {
    const client = testQueryClient();
    mockApi({ receives: [minted("TYRE1")] });
    renderScreen("FREE", [], client);
    await userEvent.type(await screen.findByLabelText(/display code/i), "TYRE1");
    await chooseEntries();
    await userEvent.selectOptions(screen.getByLabelText(/^pattern$/i), "p2");
    await userEvent.selectOptions(screen.getByLabelText(/^brand$/i), "b2");
    const brands = CATALOGUE.brands.filter((b) => b.id !== "b2");
    const refused = "that brand is not in this fleet's active catalogue; choose another";
    mockApi({
      catalogue: () => respond(200, { ...CATALOGUE, brands }),
      receives: [() => respond(422, { code: "TY011", message: refused })],
    });
    await act(() => client.refetchQueries({ queryKey: ["tyre-catalogue"] }));
    const brand = screen.getByLabelText(/^brand$/i);
    const name = CATALOGUE.brands.find((b) => b.id === "b2")!.name;
    await waitFor(() => expect(brand).toHaveDisplayValue(`${name} (no longer listed)`));
    await submit();
    expect(await screen.findByText(refused)).toBeVisible();
    expect(receivedBodies()).toMatchObject([{ sizeId: "s2", patternId: "p2", brandId: "b2" }]);
  });

  it.each([
    { filled: "chosen", own: [] },
    { filled: "filled in by itself", own: ["d1"] },
  ])(
    "keeps the only depot, $filled, when it closes, and receives into none only when the box is emptied",
    async ({ own }) => {
      const client = testQueryClient();
      const catalogue = () => respond(200, CATALOGUE);
      mockApi({
        catalogue,
        depots: () => respond(200, [{ id: "d1", name: "Isando", type: "STORE" }]),
      });
      renderScreen("FREE", own, client);
      await userEvent.type(await screen.findByLabelText(/display code/i), "TYRE1");
      await chooseEntries();
      const depot = await screen.findByLabelText(/^depot$/i);
      if (own.length === 0) await userEvent.selectOptions(depot, "d1");
      const refused = "no such active depot or store in this fleet";
      mockApi({
        catalogue,
        depots: () => respond(200, []),
        receives: [() => respond(422, { code: "TY011", message: refused }), minted("TYRE1")],
      });
      await act(() => client.invalidateQueries());
      await waitFor(() => expect(depot).toHaveDisplayValue("Isando (no longer listed)"));
      await submit();
      expect(await screen.findByText(refused)).toBeVisible();

      await userEvent.selectOptions(depot, "");
      expect(depot).toHaveFocus();
      await submit();
      expect(await screen.findByText("1 tyre received.")).toBeVisible();
      expect(receivedBodies()[0]).toMatchObject({ depotId: "d1" });
      expect(receivedBodies()[1]).not.toHaveProperty("depotId");
    },
  );

  it("purchase and received dates are sent when given, and left out when blank", async () => {
    mockApi({ receives: [minted("TYRE1"), minted("TYRE2")] });
    renderScreen("FREE");
    await userEvent.type(screen.getByLabelText(/display code/i), "TYRE1");
    await chooseEntries();
    fireEvent.change(screen.getByLabelText(/purchase date/i), {
      target: { value: "2026-09-30" },
    });
    fireEvent.change(screen.getByLabelText(/received date/i), {
      target: { value: "2026-10-01" },
    });
    await submit();
    await screen.findByRole("status");
    expect(receivedBodies()[0]).toMatchObject({
      purchaseDate: "2026-09-30",
      receivedDate: "2026-10-01",
    });

    await userEvent.type(screen.getByLabelText(/display code/i), "TYRE2");
    await chooseEntries();
    await submit();
    await screen.findByText(/TYRE2/);
    expect(receivedBodies()[1]).not.toHaveProperty("purchaseDate");
    expect(receivedBodies()[1]).not.toHaveProperty("receivedDate");
  });

  it("never coerces the price or the tread to a number: the exact strings reach receiveTyres", async () => {
    mockApi({ receives: [minted("TYRE1")] });
    renderScreen("FREE");
    await userEvent.type(screen.getByLabelText(/display code/i), "TYRE1");
    await chooseEntries({ tread: "25.0" });
    await userEvent.type(screen.getByLabelText(/unit price/i), "10.50");
    await submit();
    await screen.findByRole("status");

    const [body] = receivedBodies();
    expect(body.purchasePrice).toBe("10.50");
    expect(body.newTreadMm).toBe("25.0");
    expect(body.costSource).toBe("INVOICE");
    expect(body).not.toHaveProperty("quantity");
  });

  it.each(["4,319.91", "4319.919"])("refuses a typed price of %s in place", async (typed) => {
    mockApi({ receives: [minted("TYRE1")] });
    const { container } = renderScreen("FREE");
    await userEvent.type(screen.getByLabelText(/display code/i), "TYRE1");
    await chooseEntries();
    await userEvent.type(screen.getByLabelText(/unit price/i), typed);
    await forceSubmit(container);

    expect(receivedBodies()).toHaveLength(0);
    const price = screen.getByLabelText(/unit price/i);
    expect(price).toHaveAttribute("aria-invalid", "true");
    expect(price).toHaveAccessibleDescription(expect.stringContaining(PRICE_SHAPE_COPY));
  });

  it.each(["4319.91", "0"])("sends a typed price of %s as typed", async (typed) => {
    mockApi({ receives: [minted("TYRE1")] });
    renderScreen("FREE");
    await userEvent.type(screen.getByLabelText(/display code/i), "TYRE1");
    await chooseEntries();
    await userEvent.type(screen.getByLabelText(/unit price/i), typed);
    expect(screen.getByLabelText(/unit price/i)).not.toHaveAttribute("aria-invalid", "true");
    await submit();
    await screen.findByRole("status");

    expect(receivedBodies()[0]).toMatchObject({ purchasePrice: typed, costSource: "INVOICE" });
  });

  it("sends a typed price as an invoice price", async () => {
    mockApi({ receives: [minted("TYRE1")] });
    renderScreen("FREE");
    await userEvent.type(screen.getByLabelText(/display code/i), "TYRE1");
    await chooseEntries();
    await userEvent.type(screen.getByLabelText(/unit price/i), "500.00");
    await submit();
    await screen.findByRole("status");

    expect(receivedBodies()[0]).toMatchObject({
      purchasePrice: "500.00",
      costSource: "INVOICE",
    });
  });

  it("clears the typed code and price on success, and sends no price while it is blank", async () => {
    mockApi({ receives: [minted("TYRE1"), minted("TYRE2")] });
    renderScreen("FREE");
    await userEvent.type(screen.getByLabelText(/display code/i), "TYRE1");
    await chooseEntries();
    await userEvent.type(screen.getByLabelText(/unit price/i), "500.00");
    await submit();
    await screen.findByRole("status");
    expect(screen.getByLabelText(/display code/i)).toHaveValue("");
    expect(screen.getByLabelText(/unit price/i)).toHaveValue("");

    await userEvent.type(screen.getByLabelText(/display code/i), "TYRE2");
    await chooseEntries();
    await submit();
    await screen.findByText(/TYRE2/);

    expect(receivedBodies()[1]).toMatchObject({ displayCode: "TYRE2" });
    expect(receivedBodies()[1]).not.toHaveProperty("costSource");
    expect(receivedBodies()[1]).not.toHaveProperty("purchasePrice");
  });

  it("shows every issued display code explicitly and clears every field on success", async () => {
    mockApi({ receives: [minted("TP-00042", "TP-00043")] });
    renderScreen("GENERATED");
    await userEvent.clear(screen.getByLabelText(/quantity/i));
    await userEvent.type(screen.getByLabelText(/quantity/i), "2");
    await chooseEntries();
    await waitFor(() => expect(estimateUrls()).toHaveLength(1));
    await submit();

    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent(/TP-00042/);
    expect(status).toHaveTextContent(/TP-00043/);
    expect(receivedBodies()[0]).toStrictEqual({
      quantity: 2,
      sizeId: "s2",
      patternId: "p1",
      brandId: "b1",
      newTreadMm: "25.0",
    });
    expect(screen.getByLabelText(/quantity/i)).toHaveValue(1);
    expect(screen.getByLabelText(/^size$/i)).toHaveValue("");
    expect(screen.getByLabelText(/^brand$/i)).toHaveValue("");
    expect(screen.getByLabelText(/^pattern$/i)).toHaveValue("");
    expect(screen.getByLabelText(/new tread/i)).toHaveValue("");
  });

  it("clears a typed price on success, so the next receive follows the list", async () => {
    mockApi({ estimates: [listed("4319.91")], receives: [minted("TP-00042")] });
    renderScreen("GENERATED");
    await chooseEntries();
    const price = screen.getByLabelText(/unit price/i);
    await waitFor(() => expect(price).toHaveValue("4319.91"));
    await userEvent.clear(price);
    await userEvent.type(price, "500.00");
    await submit();
    await screen.findByRole("status");

    await chooseEntries();
    await waitFor(() => expect(screen.getByLabelText(/unit price/i)).toHaveValue("4319.91"));
    expect(screen.queryByLabelText(/invoice number/i)).not.toBeInTheDocument();
  });

  it("says the catalogue is loading and blocks submission until it arrives", async () => {
    mockApi({ catalogue: null });
    const { container } = renderScreen("GENERATED");

    expect(await screen.findByText(/loading the tyre catalogue/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /receive/i })).toBeDisabled();
    await forceSubmit(container);
    expect(receivedBodies()).toHaveLength(0);
  });

  it("says the catalogue could not be loaded and blocks submission", async () => {
    mockApi({ catalogue: () => respond(500, { code: "internal", message: "internal error" }) });
    const { container } = renderScreen("GENERATED");

    const sentence = await screen.findByText("We could not load the tyre catalogue.");
    expect(sentence.closest("form")).toBe(container.querySelector("form"));
    expect(screen.getByRole("button", { name: /^receive$/i })).toBeDisabled();
    await forceSubmit(container);
    expect(receivedBodies()).toHaveLength(0);
  });

  it.each([
    { lacking: "no sizes", catalogue: { ...CATALOGUE, sizes: [] } },
    {
      lacking: "no new-tyre patterns",
      catalogue: {
        ...CATALOGUE,
        patterns: [
          {
            id: "p3",
            name: "Recap",
            brandId: null,
            appliesTo: "RETREAD",
            platformCatalogueId: null,
          },
        ],
      },
    },
  ])(
    "sends the operator to an administrator when the catalogue has $lacking",
    async ({ catalogue }) => {
      mockApi({ catalogue: () => respond(200, catalogue) });
      const { container } = renderScreen("GENERATED");

      expect(await screen.findByText(/no tyre catalogue yet/i)).toBeInTheDocument();
      expect(screen.queryByLabelText(/^size$/i)).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: /receive/i })).toBeDisabled();
      await forceSubmit(container);
      expect(receivedBodies()).toHaveLength(0);
    },
  );

  describe("the depot", () => {
    const DEPOTS = [
      { id: "d1", name: "Johannesburg", type: "DEPOT" },
      { id: "d2", name: "Pretoria", type: "STORE" },
      { id: "d3", name: "Retread Co", type: "RETREADER" },
    ];
    const depots = () => respond(200, DEPOTS);

    it("offers the fleet's active depots and stores only, and requires one", async () => {
      mockApi({ depots });
      renderScreen("GENERATED");

      const depot = await screen.findByLabelText(/^depot$/i);
      expect(optionNames(depot)).toEqual(["Choose a depot or store", "Johannesburg", "Pretoria"]);
      expect(depot).toBeRequired();
      expect(depot).toHaveValue("");
    });

    it.each([
      { own: ["d2"], want: "d2", says: "Pretoria" },
      { own: ["d1", "d2"], want: "", says: "nothing" },
      { own: [], want: "", says: "nothing" },
    ])("with the user's depots $own pre-selects $says", async ({ own, want }) => {
      mockApi({ depots });
      renderScreen("GENERATED", own);

      await screen.findByRole("option", { name: "Pretoria" });
      expect(screen.getByLabelText(/^depot$/i)).toHaveValue(want);
    });

    it("sends the chosen depot with the receive", async () => {
      mockApi({ depots, receives: [minted("BAC-00001")] });
      renderScreen("GENERATED");
      await chooseEntries();
      await userEvent.selectOptions(await screen.findByLabelText(/^depot$/i), "d1");
      await submit();
      await screen.findByRole("status");

      expect(receivedBodies()[0]).toMatchObject({ depotId: "d1" });
    });

    it("sends nothing while no depot is chosen", async () => {
      mockApi({ depots, receives: [minted("BAC-00001")] });
      const { container } = renderScreen("GENERATED");
      await chooseEntries();
      await screen.findByLabelText(/^depot$/i);
      await forceSubmit(container);

      expect(receivedBodies()).toHaveLength(0);
    });

    it("says the depots could not be loaded and blocks submission", async () => {
      mockApi({
        depots: () => respond(500, { code: "internal", message: "internal error" }),
        receives: [minted("BAC-00001")],
      });
      const { container } = renderScreen("GENERATED");
      await chooseEntries();

      const sentence = await screen.findByText("We could not load the depots.");
      expect(sentence.closest("form")).toBe(container.querySelector("form"));
      expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /^receive$/i })).toBeDisabled();
      await forceSubmit(container);
      expect(receivedBodies()).toHaveLength(0);
    });

    it("asks for no depot in a fleet with none, and sends none", async () => {
      mockApi({ receives: [minted("BAC-00001")] });
      renderScreen("GENERATED");
      await chooseEntries();
      await submit();
      await screen.findByRole("status");

      expect(screen.queryByLabelText(/^depot$/i)).not.toBeInTheDocument();
      expect(receivedBodies()[0]).not.toHaveProperty("depotId");
    });
  });

  it("renders the register's own message for a speakable refusal", async () => {
    mockApi({
      receives: [
        () =>
          respond(409, {
            code: "display_code_taken",
            message: "an active tyre already carries that display code",
          }),
      ],
    });
    renderScreen("FREE");
    await userEvent.type(screen.getByLabelText(/display code/i), "DUPE1");
    await chooseEntries();
    await submit();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /already carries that display code/i,
    );
  });

  it("renders app.receive_tyres' own TY011 message", async () => {
    mockApi({
      receives: [
        () =>
          respond(422, {
            code: "TY011",
            message:
              "that pattern is not in this fleet's active catalogue; choose another, or ask an administrator to add it",
          }),
      ],
    });
    renderScreen("FREE");
    await userEvent.type(screen.getByLabelText(/display code/i), "TYRE1");
    await chooseEntries();
    await submit();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "that pattern is not in this fleet's active catalogue; choose another, or ask an administrator to add it",
    );
  });

  it("falls back to a generic message for a refusal with an unrecognised code", async () => {
    mockApi({ receives: [() => respond(500, { code: "boom", message: "unrecognised" })] });
    renderScreen("FREE");
    await userEvent.type(screen.getByLabelText(/display code/i), "TYRE1");
    await chooseEntries();
    await submit();

    const alert = await screen.findByRole("alert");
    expect(alert).not.toHaveTextContent(/unrecognised/i);
    expect(alert).toHaveTextContent(/could not be received/i);
  });

  it("names the permission problem for a receive refused as forbidden", async () => {
    mockApi({ receives: [() => respond(403, { code: "forbidden", message: "no" })] });
    renderScreen("FREE");
    await userEvent.type(screen.getByLabelText(/display code/i), "TYRE1");
    await chooseEntries();
    await submit();

    expect(await screen.findByRole("alert")).toHaveTextContent(/permission to receive tyres/i);
  });
});
