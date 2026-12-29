import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import type { TyreCatalogue, TyrePattern } from "../api/catalogue";
import { formatMoney, useCurrency } from "../api/money";
import type { PriceEstimate } from "../api/receipts";
import { refusalMessage, type RefusalWording } from "../api/refusal";
import { receiveTyres, type NewTyres, type ReceivedTyre } from "../api/tyres";
import type { Depot } from "../api/units";
import { useActor } from "../auth/actorContext";
import { Load, type Loadable, type Reading } from "../office/Load";
import { firstPageReads, theDepots, theListPrice, theTyreCatalogue } from "../office/reads";
import { useTenantDate } from "../time/tenantTime";
import { Banner } from "../ui/Banner";
import { Button } from "../ui/Button";
import { Card } from "../ui/Card";
import { Field } from "../ui/Field";
import { PageHeader } from "../ui/PageHeader";
import { Select } from "../ui/Select";
import { TextInput } from "../ui/TextInput";
import { useFocusInvalid } from "../ui/useFocusInvalid";
import { priceMisshapen, priceShapeError, treadMisshapen, TREAD_SHAPE_ERROR } from "./figureShapes";
import { byNaturalCode } from "../format/naturalOrder";
import "./fleet.css";

const RECEIVE_WORDING: RefusalWording = {
  speakable: ["display_code_taken", "TY011"],
  forbidden: "You do not have permission to receive tyres.",
  fallback: "The tyres could not be received. Try again, or call support if it keeps happening.",
};

function newTyrePatterns(catalogue: TyreCatalogue, brandId: string): TyrePattern[] {
  return catalogue.patterns
    .filter((p) => p.appliesTo !== "RETREAD")
    .filter((p) => brandId === "" || p.brandId === null || p.brandId === brandId);
}

export function ReceiveTyre() {
  return (
    <section aria-labelledby="receive-tyre-heading" className="fleet-form-page tr-stack">
      <PageHeader title="Receive tyres" headingId="receive-tyre-heading" />
      <Load of={theTyreCatalogue()} beside quietWhileLoading>
        {(catalogue) => (
          <Load of={theDepots()} beside quietWhileLoading>
            {(depots) => <ReceiveForm catalogue={catalogue} allDepots={depots} />}
          </Load>
        )}
      </Load>
    </section>
  );
}

function SaysAtTheBoxes<T>({ of }: { of: Loadable<T> }) {
  return (
    <Load of={of} beside>
      {() => null}
    </Load>
  );
}

function ReceiveForm({
  catalogue,
  allDepots,
}: {
  catalogue: TyreCatalogue | null;
  allDepots: Depot[] | null;
}) {
  const actor = useActor();
  const isFree = actor?.displayCodePolicy === "FREE";

  const [quantity, setQuantity] = useState("1");
  const [depotChoice, setDepotChoice] = useState<string | null>(null);
  const [displayCode, setDisplayCode] = useState("");
  const [sizeId, setSizeId] = useState("");
  const [brandId, setBrandId] = useState("");
  const [brandFromPattern, setBrandFromPattern] = useState(false);
  const [patternId, setPatternId] = useState("");
  const [newTread, setNewTread] = useState("");
  const [typedInvoicePrice, setTypedInvoicePrice] = useState<string | null>(null);
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [purchaseDate, setPurchaseDate] = useState("");
  const [receivedDate, setReceivedDate] = useState("");
  const [received, setReceived] = useState<ReceivedTyre[] | null>(null);
  const focusInvalid = useFocusInvalid();
  const currency = useCurrency();
  const asDate = useTenantDate();
  const queryClient = useQueryClient();

  const sizes = catalogue?.sizes ?? [];
  const brands = catalogue?.brands ?? [];
  const patterns = catalogue ? newTyrePatterns(catalogue, brandId) : [];
  const price = theListPrice({ sizeId, patternId, brandId, receivedDate });

  const receive = useMutation({
    mutationFn: receiveTyres,
    networkMode: "always",
    onSuccess: (tyres) => {
      for (const queryKey of firstPageReads()) void queryClient.invalidateQueries({ queryKey });
      setReceived(tyres);
      setDepotChoice(null);
      setQuantity("1");
      setDisplayCode("");
      setSizeId("");
      setBrandId("");
      setBrandFromPattern(false);
      setPatternId("");
      setNewTread("");
      setTypedInvoicePrice(null);
      setInvoiceNumber("");
      setPurchaseDate("");
      setReceivedDate("");
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: price.queryKey });
    },
  });

  const ready = catalogue !== null && sizes.length > 0 && newTyrePatterns(catalogue, "").length > 0;

  const depots = (allDepots ?? [])
    .filter((d) => d.type === "DEPOT" || d.type === "STORE")
    .sort((a, b) => byNaturalCode(a.name, b.name));
  const ownDepots = depots.filter((d) => actor?.depots.includes(d.id) === true);
  if (depotChoice === null && ownDepots.length === 1) setDepotChoice(ownDepots[0].id);
  const depotId = depotChoice ?? "";

  const treadBad = treadMisshapen(newTread);

  const invoicePrice = typedInvoicePrice !== null && typedInvoicePrice.trim() !== "";
  const priceBad = typedInvoicePrice !== null && priceMisshapen(typedInvoicePrice);

  function brandOf(id: string): string | null {
    return catalogue?.patterns.find((p) => p.id === id)?.brandId ?? null;
  }

  function chooseSize(id: string) {
    setSizeId(id);
    setTypedInvoicePrice(null);
  }

  function choosePattern(id: string) {
    setPatternId(id);
    setTypedInvoicePrice(null);
    const brand = brandOf(id);
    if (brand !== null) {
      if (brand !== brandId) {
        setBrandId(brand);
        setBrandFromPattern(true);
      }
    } else if (brandFromPattern) {
      setBrandId("");
      setBrandFromPattern(false);
    }
  }

  function chooseBrand(id: string) {
    setBrandId(id);
    setBrandFromPattern(false);
    setTypedInvoicePrice(null);
    const brand = brandOf(patternId);
    if (brand !== null && brand !== id) setPatternId("");
  }

  const waitsForPrice = ({ readAt, asking }: Reading) =>
    asking || (readAt === null && !invoicePrice);

  function priceHint(listed: PriceEstimate | null, reading: Reading): string {
    if (invoicePrice) {
      return listed === null
        ? "This is an invoice price."
        : `This is an invoice price, not the price list estimate of ${formatMoney(listed.typicalPrice, currency)}.`;
    }
    if (listed !== null && typedInvoicePrice === null) {
      const scope = listed.brandSpecific ? "this size and brand" : "this size, any brand";
      return `Price list estimate for ${scope}, effective ${asDate(listed.effectiveFrom)}`;
    }
    if (waitsForPrice(reading) && !reading.asking) {
      return "Type the invoice price to receive these tyres without the list price.";
    }
    return "Leave the price blank to add this tyre to the awaiting-cost queue.";
  }

  function submit(e: FormEvent, listed: PriceEstimate | null, reading: Reading) {
    e.preventDefault();
    if (!ready) return;
    if (isFree && displayCode.trim() === "") return;
    if (!isFree && quantity.trim() === "") return;
    if (sizeId === "" || patternId === "" || waitsForPrice(reading)) return;
    if (newTread === "" || treadBad || priceBad) {
      focusInvalid(e.currentTarget);
      return;
    }
    if (allDepots === null || (depots.length > 0 && depotId === "")) return;
    setReceived(null);

    const invoice = invoiceNumber.trim();
    const body: NewTyres = {
      ...(invoicePrice
        ? {
            costSource: "INVOICE",
            purchasePrice: typedInvoicePrice,
            ...(invoice === "" ? {} : { invoiceNumber: invoice }),
          }
        : listed !== null && typedInvoicePrice === null
          ? { costSource: "PRICE_LIST_ESTIMATE", purchasePrice: listed.typicalPrice }
          : {}),
      ...(isFree ? { displayCode } : { quantity: Number(quantity) }),
      sizeId,
      patternId,
      newTreadMm: newTread.trim(),
    };
    if (brandId !== "") body.brandId = brandId;
    if (depotId !== "") body.depotId = depotId;
    if (purchaseDate !== "") body.purchaseDate = purchaseDate;
    if (receivedDate !== "") body.receivedDate = receivedDate;
    receive.mutate(body);
  }

  return (
    <>
      <Load of={price} beside quietWhileLoading>
        {(listed, reading) => (
          <form className="tr-stack" onSubmit={(e) => submit(e, listed, reading)}>
            <Card>
              <div className="fleet-fields">
                {isFree ? (
                  <Field label="Display code">
                    <TextInput
                      id="displayCode"
                      name="displayCode"
                      mono
                      value={displayCode}
                      onChange={(e) => setDisplayCode(e.target.value)}
                      autoComplete="off"
                      spellCheck={false}
                      required
                    />
                  </Field>
                ) : (
                  <>
                    <p className="fleet-hint fleet-fields__wide">
                      The platform assigns the next code. Mark the sidewall with the code shown
                      after saving.
                    </p>
                    <Field label="Quantity">
                      <TextInput
                        id="quantity"
                        name="quantity"
                        type="number"
                        mono
                        min={1}
                        max={200}
                        value={quantity}
                        onChange={(e) => setQuantity(e.target.value)}
                        required
                      />
                    </Field>
                  </>
                )}

                <SaysAtTheBoxes of={theTyreCatalogue()} />
                {catalogue !== null && !ready && (
                  <p className="fleet-callout fleet-fields__wide">
                    This fleet has no tyre catalogue yet. Ask an administrator to add its tyre sizes
                    and new-tyre patterns.
                  </p>
                )}
                {ready && (
                  <>
                    <Field label="Size">
                      <Select
                        id="sizeId"
                        name="sizeId"
                        value={sizeId}
                        onChange={(e) => chooseSize(e.target.value)}
                        required
                        options={[
                          { value: "", label: "Choose a size" },
                          ...sizes.map((z) => ({ value: z.id, label: z.name })),
                        ]}
                      />
                    </Field>

                    <Field label="Brand">
                      <Select
                        id="brandId"
                        name="brandId"
                        value={brandId}
                        onChange={(e) => chooseBrand(e.target.value)}
                        options={[
                          { value: "", label: "No brand chosen" },
                          ...brands.map((b) => ({ value: b.id, label: b.name })),
                        ]}
                      />
                    </Field>

                    <Field label="Pattern">
                      <Select
                        id="patternId"
                        name="patternId"
                        value={patternId}
                        onChange={(e) => choosePattern(e.target.value)}
                        required
                        options={[
                          { value: "", label: "Choose a pattern" },
                          ...patterns.map((pt) => ({ value: pt.id, label: pt.name })),
                        ]}
                      />
                    </Field>
                  </>
                )}

                <Field label="New tread (mm)" error={treadBad ? TREAD_SHAPE_ERROR : undefined}>
                  <TextInput
                    id="newTreadMm"
                    name="newTreadMm"
                    mono
                    inputMode="decimal"
                    autoComplete="off"
                    value={newTread}
                    onChange={(e) => setNewTread(e.target.value)}
                    required
                    aria-invalid={treadBad}
                  />
                </Field>

                <Field label="Received date (optional, blank is today)">
                  <TextInput
                    id="receivedDate"
                    name="receivedDate"
                    type="date"
                    autoComplete="off"
                    value={receivedDate}
                    onChange={(e) => setReceivedDate(e.target.value)}
                  />
                </Field>

                <SaysAtTheBoxes of={theDepots()} />
                {(depots.length > 0 || depotChoice !== null) && (
                  <Field label="Depot">
                    <Select
                      id="depotId"
                      name="depotId"
                      value={depotId}
                      onChange={(e) => setDepotChoice(e.target.value)}
                      required={depots.length > 0}
                      options={[
                        { value: "", label: "Choose a depot or store" },
                        ...depots.map((d) => ({ value: d.id, label: d.name })),
                      ]}
                    />
                  </Field>
                )}
              </div>
            </Card>

            <Card>
              <div className="fleet-fields">
                <div className="fleet-field-group">
                  <Field label="Unit price" error={priceBad ? priceShapeError("price") : undefined}>
                    <TextInput
                      id="purchasePrice"
                      name="purchasePrice"
                      mono
                      inputMode="decimal"
                      autoComplete="off"
                      value={typedInvoicePrice ?? listed?.typicalPrice ?? ""}
                      onChange={(e) => setTypedInvoicePrice(e.target.value)}
                      aria-describedby="purchasePrice-source"
                    />
                  </Field>
                  <p className="fleet-hint" id="purchasePrice-source" aria-live="polite">
                    {priceHint(listed, reading)}
                  </p>
                  <Load of={price} beside>
                    {() => null}
                  </Load>
                </div>

                {invoicePrice && (
                  <Field label="Invoice number (optional)">
                    <TextInput
                      id="invoiceNumber"
                      name="invoiceNumber"
                      mono
                      autoComplete="off"
                      spellCheck={false}
                      value={invoiceNumber}
                      onChange={(e) => setInvoiceNumber(e.target.value)}
                    />
                  </Field>
                )}

                <Field label="Purchase date (optional)">
                  <TextInput
                    id="purchaseDate"
                    name="purchaseDate"
                    type="date"
                    autoComplete="off"
                    value={purchaseDate}
                    onChange={(e) => setPurchaseDate(e.target.value)}
                  />
                </Field>
              </div>
            </Card>

            <div className="fleet-form-actions">
              <Button
                variant="primary"
                type="submit"
                disabled={
                  receive.isPending || !ready || waitsForPrice(reading) || allDepots === null
                }
              >
                {receive.isPending ? "Receiving…" : "Receive"}
              </Button>
            </div>
          </form>
        )}
      </Load>

      {receive.isError && (
        <Banner tone="critical" title={refusalMessage(receive.error, RECEIVE_WORDING)} />
      )}

      {received && (
        <Banner
          tone="success"
          title={`${received.length === 1 ? "1 tyre" : `${received.length} tyres`} received.`}
        >
          <ul className="fleet-codes">
            {received.map((t) => (
              <li key={t.id}>{t.displayCode}</li>
            ))}
          </ul>
        </Banner>
      )}
    </>
  );
}
