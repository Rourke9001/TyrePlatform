import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import { fetchTyreCatalogue, type TyreCatalogue, type TyrePattern } from "../api/catalogue";
import { getDevTenantId } from "../api/devTenant";
import { formatMoney, useCurrency } from "../api/money";
import { fetchPriceEstimate } from "../api/receipts";
import { refusalMessage } from "../api/refusal";
import { receiveTyres, type NewTyres, type ReceivedTyre } from "../api/tyres";
import { fetchDepots } from "../api/units";
import { useActor } from "../auth/actorContext";
import { useTenantDate } from "../time/tenantTime";
import { Banner } from "../ui/Banner";
import { Button } from "../ui/Button";
import { Card } from "../ui/Card";
import { Field } from "../ui/Field";
import { PageHeader } from "../ui/PageHeader";
import { Select } from "../ui/Select";
import { TextInput } from "../ui/TextInput";
import { useFocusInvalid } from "../ui/useFocusInvalid";
import { priceMisshapen, PRICE_SHAPE_ERROR } from "./priceShape";
import { byNaturalCode } from "./unit/naturalOrder";
import { depotsKey, priceEstimateKey, tyreCatalogueKey } from "./unit/queryKeys";
import "./fleet.css";

const RECEIVE_WORDING = {
  speakable: ["display_code_taken", "TY011"],
  forbidden: "You do not have permission to receive tyres.",
  fallback: "The tyres could not be received. Try again, or call support if it keeps happening.",
};

const TREAD_SHAPE = /^\d{1,3}(\.\d)?$/;

function newTyrePatterns(catalogue: TyreCatalogue, brandId: string): TyrePattern[] {
  return catalogue.patterns
    .filter((p) => p.appliesTo !== "RETREAD")
    .filter((p) => brandId === "" || p.brandId === null || p.brandId === brandId)
    .sort((a, b) => byNaturalCode(a.name, b.name));
}

export function ReceiveTyre() {
  const actor = useActor();
  const isFree = actor?.displayCodePolicy === "FREE";
  const tenantKey = getDevTenantId() ?? "default";

  const catalogue = useQuery({
    queryKey: tyreCatalogueKey(tenantKey),
    queryFn: fetchTyreCatalogue,
  });
  const depotsRead = useQuery({ queryKey: depotsKey(tenantKey), queryFn: () => fetchDepots() });

  const [quantity, setQuantity] = useState("1");
  const [depotChoice, setDepotChoice] = useState<string | null>(null);
  const [displayCode, setDisplayCode] = useState("");
  const [sizeId, setSizeId] = useState("");
  const [brandId, setBrandId] = useState("");
  const [brandFromPattern, setBrandFromPattern] = useState(false);
  const [patternId, setPatternId] = useState("");
  const [newTread, setNewTread] = useState("");
  const [typed, setTyped] = useState<string | null>(null);
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [purchaseDate, setPurchaseDate] = useState("");
  const [receivedDate, setReceivedDate] = useState("");
  const [received, setReceived] = useState<ReceivedTyre[] | null>(null);
  const focusInvalid = useFocusInvalid();
  const currency = useCurrency();
  const asDate = useTenantDate();
  const queryClient = useQueryClient();

  const estimateKey = priceEstimateKey(tenantKey, sizeId, patternId, brandId, receivedDate);
  const estimateWanted = sizeId !== "" && patternId !== "";
  const estimate = useQuery({
    queryKey: estimateKey,
    queryFn: () =>
      fetchPriceEstimate({
        sizeId,
        patternId,
        brandId: brandId === "" ? undefined : brandId,
        receivedDate: receivedDate === "" ? undefined : receivedDate,
      }),
    enabled: estimateWanted,
  });

  const receive = useMutation({
    mutationFn: receiveTyres,
    onSuccess: (tyres) => {
      setReceived(tyres);
      setDepotChoice(null);
      setQuantity("1");
      setDisplayCode("");
      setSizeId("");
      setBrandId("");
      setBrandFromPattern(false);
      setPatternId("");
      setNewTread("");
      setTyped(null);
      setInvoiceNumber("");
      setPurchaseDate("");
      setReceivedDate("");
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: estimateKey });
    },
  });

  // TanStack Query keeps data but drops isSuccess when a background refetch
  // fails, so this reads data and the pickers stay.
  const loaded = catalogue.data ?? null;
  const sizes = loaded ? [...loaded.sizes].sort((a, b) => byNaturalCode(a.name, b.name)) : [];
  const brands = loaded ? [...loaded.brands].sort((a, b) => byNaturalCode(a.name, b.name)) : [];
  const patterns = loaded ? newTyrePatterns(loaded, brandId) : [];
  const ready = loaded !== null && sizes.length > 0 && newTyrePatterns(loaded, "").length > 0;

  const depotsLoaded = depotsRead.data !== undefined;
  const depots = (depotsRead.data ?? [])
    .filter((d) => d.type === "DEPOT" || d.type === "STORE")
    .sort((a, b) => byNaturalCode(a.name, b.name));
  const ownDepots = depots.filter((d) => actor?.depots.includes(d.id) === true);
  const depotId = depotChoice ?? (ownDepots.length === 1 ? (ownDepots[0]?.id ?? "") : "");

  const treadEntered = newTread !== "";
  const treadShaped = TREAD_SHAPE.test(newTread.trim());
  const treadMisshapen = treadEntered && !treadShaped;

  const listed = estimateWanted ? (estimate.data ?? null) : null;
  const estimateReading = estimateWanted && estimate.isFetching;
  const estimateFailed = estimateWanted && estimate.isError && !estimate.isFetching;
  const shownPrice = typed ?? listed?.typicalPrice ?? "";
  const invoicePrice = typed !== null && typed.trim() !== "";
  const priceBad = typed !== null && priceMisshapen(typed);
  const listPrice = typed === null && listed !== null;
  const priceUnsettled = estimateReading || (estimateFailed && !invoicePrice);

  function brandOf(id: string): string | null {
    return loaded?.patterns.find((p) => p.id === id)?.brandId ?? null;
  }

  function chooseSize(id: string) {
    setSizeId(id);
    setTyped(null);
  }

  function choosePattern(id: string) {
    setPatternId(id);
    setTyped(null);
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
    setTyped(null);
    const brand = brandOf(patternId);
    if (brand !== null && brand !== id) setPatternId("");
  }

  function priceHint(): string {
    if (invoicePrice) {
      return listed === null
        ? "This is an invoice price."
        : `This is an invoice price, not the price list estimate of ${formatMoney(listed.typicalPrice, currency)}.`;
    }
    if (listPrice) {
      const scope = listed.brandSpecific ? "this size and brand" : "this size, any brand";
      return `Price list estimate for ${scope}, effective ${asDate(listed.effectiveFrom)}`;
    }
    return "Leave the price blank to add this tyre to the awaiting-cost queue.";
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!ready) return;
    if (isFree && displayCode.trim() === "") return;
    if (!isFree && quantity.trim() === "") return;
    if (sizeId === "" || patternId === "" || priceUnsettled) return;
    if (!treadShaped || priceBad) {
      focusInvalid(e.currentTarget);
      return;
    }
    if (!depotsLoaded || (depots.length > 0 && depotId === "")) return;
    setReceived(null);

    const body: NewTyres = {
      ...(isFree ? { displayCode } : { quantity: Number(quantity) }),
      sizeId,
      patternId,
      newTreadMm: newTread.trim(),
    };
    if (brandId !== "") body.brandId = brandId;
    if (depotId !== "") body.depotId = depotId;
    if (invoicePrice) {
      body.purchasePrice = typed;
      body.costSource = "INVOICE";
      if (invoiceNumber.trim() !== "") body.invoiceNumber = invoiceNumber.trim();
    } else if (listPrice) {
      body.purchasePrice = listed.typicalPrice;
      body.costSource = "PRICE_LIST_ESTIMATE";
    }
    if (purchaseDate !== "") body.purchaseDate = purchaseDate;
    if (receivedDate !== "") body.receivedDate = receivedDate;
    receive.mutate(body);
  }

  return (
    <section aria-labelledby="receive-tyre-heading" className="fleet-form-page tr-stack">
      <PageHeader title={<span id="receive-tyre-heading">Receive tyres</span>} />

      <form className="tr-stack" onSubmit={submit}>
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
                  The platform assigns the next code. Mark the sidewall with the code shown after
                  saving.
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

            {catalogue.isPending && (
              <p className="fleet-hint fleet-fields__wide">Loading the tyre catalogue…</p>
            )}
            {catalogue.isError && catalogue.data === undefined && (
              <Banner
                className="fleet-fields__wide"
                tone="critical"
                title="The tyre catalogue could not be loaded. Check your connection, then retry."
                action={<Button onClick={() => void catalogue.refetch()}>Retry</Button>}
              />
            )}
            {loaded !== null && !ready && (
              <p className="fleet-callout fleet-fields__wide">
                This fleet has no tyre catalogue yet. Ask an administrator to add its tyre sizes and
                new-tyre patterns.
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

            <Field
              label="New tread (mm)"
              error={
                treadMisshapen
                  ? "Enter the depth in millimetres, for example 25.0. Use at most three digits and one decimal place."
                  : undefined
              }
            >
              <TextInput
                id="newTreadMm"
                name="newTreadMm"
                mono
                inputMode="decimal"
                autoComplete="off"
                value={newTread}
                onChange={(e) => setNewTread(e.target.value)}
                required
                aria-invalid={treadMisshapen}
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

            {depotsRead.isError && !depotsLoaded && (
              <Banner
                className="fleet-fields__wide"
                tone="critical"
                title="The depots could not be loaded. Check your connection, then retry."
                action={<Button onClick={() => void depotsRead.refetch()}>Retry</Button>}
              />
            )}
            {depots.length > 0 && (
              <Field label="Depot">
                <Select
                  id="depotId"
                  name="depotId"
                  value={depotId}
                  onChange={(e) => setDepotChoice(e.target.value)}
                  required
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
              <Field label="Unit price" error={priceBad ? PRICE_SHAPE_ERROR : undefined}>
                <TextInput
                  id="purchasePrice"
                  name="purchasePrice"
                  mono
                  inputMode="decimal"
                  autoComplete="off"
                  value={shownPrice}
                  onChange={(e) => setTyped(e.target.value)}
                  aria-describedby="purchasePrice-source"
                />
              </Field>
              <p className="fleet-hint" id="purchasePrice-source" aria-live="polite">
                {priceHint()}
              </p>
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

            {estimateFailed && (
              <Banner
                className="fleet-fields__wide"
                tone="critical"
                title="The price list could not be read. Retry, or type the invoice price."
                action={<Button onClick={() => void estimate.refetch()}>Retry</Button>}
              />
            )}
          </div>
        </Card>

        <div className="fleet-form-actions">
          <Button
            variant="primary"
            type="submit"
            disabled={receive.isPending || !ready || priceUnsettled || !depotsLoaded}
          >
            {receive.isPending ? "Receiving…" : "Receive"}
          </Button>
        </div>
      </form>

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
    </section>
  );
}
