import { useQuery } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { Link } from "react-router";

import { getDevTenantId } from "../../api/devTenant";
import { type Money, moneyText, useCurrency } from "../../api/money";
import {
  fetchTyreRegister,
  isDisposed,
  type Destination,
  type Tyre,
  type TyreRegisterFilters,
} from "../../api/tyres";
import { useCan } from "../../auth/actorContext";
import {
  casingBasisLabel,
  costSourceLabel,
  rateBasisLabel,
  tyreStateLabel,
} from "../../domain/vocabulary";
import { formatCount } from "../../format/numbers";
import { useTenantDate } from "../../time/tenantTime";
import { Banner } from "../../ui/Banner";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { Checkbox } from "../../ui/Checkbox";
import { Field } from "../../ui/Field";
import { PlusIcon } from "../../ui/icons/Plus";
import { RefreshIcon } from "../../ui/icons/Refresh";
import { PageHeader } from "../../ui/PageHeader";
import { TextInput } from "../../ui/TextInput";
import { TableScroll } from "../../ui/DataTable";
import { byNaturalCode } from "../../format/naturalOrder";
import { tyresKey } from "../unit/queryKeys";
import { CostForm } from "./CostForm";
import { DispatchForm } from "./DispatchForm";
import { DisposeForm } from "./DisposeForm";
import { MarkCodeForm } from "./MarkCodeForm";
import { ReturnToStockButton } from "./ReturnToStockButton";
import { TransferForm } from "./TransferForm";
import "../fleet.css";

function MoneyCell({
  value,
  basis,
  currency,
}: {
  value: Money | null;
  basis: string;
  currency: string;
}) {
  return (
    <td data-align="right" data-mono="true">
      {moneyText(value, true, currency)}
      {value !== null && (
        <>
          {" "}
          <span className="fleet-basis">{basis}</span>
        </>
      )}
    </td>
  );
}

function multiMatchNote(count: number, code: string): string {
  const subject = count === 2 ? "Two tyres" : `${count} tyres`;
  return `${subject} carried code ${code} on that date. Resolve by eye, the system never guesses.`;
}

type ActedOn =
  | { kind: "dispatch"; code: string; destination: Destination }
  | { kind: "return"; code: string }
  | { kind: "transfer"; code: string; depotName: string }
  | { kind: "dispose"; code: string }
  | { kind: "cost"; code: string }
  | { kind: "mark"; codes: string[] };

function actedMessage(acted: ActedOn): string {
  switch (acted.kind) {
    case "return":
      return `Tyre ${acted.code} was returned to stock.`;
    case "transfer":
      return `Tyre ${acted.code} was transferred to ${acted.depotName}.`;
    case "dispose":
      return `Tyre ${acted.code} was disposed of.`;
    case "cost":
      return `Tyre ${acted.code}'s cost was recorded.`;
    case "mark":
      return acted.codes.length === 1
        ? `Code ${acted.codes[0] ?? ""} recorded as marked.`
        : `${formatCount(acted.codes.length)} codes recorded as marked: ${acted.codes.join(", ")}.`;
    default: {
      const place =
        acted.destination === "AT_RETREADER" ? "the retreader" : "the breakdown supplier";
      return `Tyre ${acted.code} was sent to ${place}.`;
    }
  }
}

const FITTED_TEXT = "Fitted, see the unit";

function rowActions(t: Tyre, tenantKey: string, onActed: (acted: ActedOn) => void) {
  if (isDisposed(t.state)) return "—";
  switch (t.state) {
    case "IN_STOCK":
      return (
        <div className="tyres-row-actions">
          <TransferForm
            tyre={t}
            tenantKey={tenantKey}
            onSuccess={(depotName) => onActed({ kind: "transfer", code: t.displayCode, depotName })}
          />
          <DisposeForm
            tyre={t}
            tenantKey={tenantKey}
            onSuccess={() => onActed({ kind: "dispose", code: t.displayCode })}
          />
        </div>
      );
    case "REMOVED":
      return (
        <div className="tyres-row-actions">
          <ReturnToStockButton
            tyre={t}
            tenantKey={tenantKey}
            onSuccess={() => onActed({ kind: "return", code: t.displayCode })}
          />
          <DispatchForm
            tyre={t}
            tenantKey={tenantKey}
            onSuccess={(destination) =>
              onActed({ kind: "dispatch", code: t.displayCode, destination })
            }
          />
          <DisposeForm
            tyre={t}
            tenantKey={tenantKey}
            onSuccess={() => onActed({ kind: "dispose", code: t.displayCode })}
          />
        </div>
      );
    case "AT_BREAKDOWN_SUPPLIER":
      return (
        <ReturnToStockButton
          tyre={t}
          tenantKey={tenantKey}
          onSuccess={() => onActed({ kind: "return", code: t.displayCode })}
        />
      );
    case "AT_RETREADER":
      return "At the retreader, log the return under Retreads";
    case "FITTED":
      return FITTED_TEXT;
    default:
      return "—";
  }
}

function locationText(t: Tyre): string {
  if (t.state === "FITTED") return FITTED_TEXT;
  return t.depotName ?? "—";
}

export function TyreList() {
  const tenantKey = getDevTenantId() ?? "default";
  const currency = useCurrency();
  const canLogRetread = useCan("LogRetread");
  const asOf = useTenantDate();

  const [awaitingCost, setAwaitingCost] = useState(false);
  const [onlyCodesToMark, setOnlyCodesToMark] = useState(false);
  const [codeInput, setCodeInput] = useState("");
  const [dateInput, setDateInput] = useState("");
  const [lookup, setLookup] = useState<{ code: string; codeAsOfDate: string } | null>(null);
  const [acted, setActed] = useState<ActedOn | null>(null);

  const filters: TyreRegisterFilters = lookup ?? { awaitingCost, onlyCodesToMark };

  const tyres = useQuery({
    queryKey: [...tyresKey(tenantKey), filters],
    queryFn: () => fetchTyreRegister(filters),
  });

  function submitLookup(e: FormEvent) {
    e.preventDefault();
    if (codeInput.trim() === "" || dateInput === "") return;
    setLookup({ code: codeInput.trim(), codeAsOfDate: dateInput });
    setActed(null);
  }

  function clearLookup() {
    setLookup(null);
    setCodeInput("");
    setDateInput("");
    setActed(null);
  }

  const rows = tyres.isSuccess
    ? [...tyres.data.tyres].sort((a, b) => byNaturalCode(a.displayCode, b.displayCode))
    : [];
  const moneyVisible = tyres.data?.moneyVisible ?? false;

  function sharesPendingReceipt(t: Tyre): boolean {
    return (
      t.receiptId !== null &&
      rows.some((o) => o.id !== t.id && o.codePending && o.receiptId === t.receiptId)
    );
  }

  return (
    <section aria-labelledby="tyres-heading" className="fleet-page tr-stack">
      <PageHeader
        title="Tyres"
        headingId="tyres-heading"
        actions={
          <>
            <Button to="/fleet/tyres/new" variant="primary" icon={PlusIcon}>
              Receive tyres
            </Button>
            {canLogRetread && (
              <Button to="/fleet/tyres/retreads" icon={RefreshIcon}>
                Retreads
              </Button>
            )}
          </>
        }
      />

      <form className="fleet-toolbar" onSubmit={submitLookup}>
        <Field label="Display code">
          <TextInput
            id="lookup-code"
            mono
            value={codeInput}
            onChange={(e) => setCodeInput(e.target.value)}
            required
          />
        </Field>
        <Field label="As of date">
          <TextInput
            id="lookup-date"
            type="date"
            value={dateInput}
            onChange={(e) => setDateInput(e.target.value)}
            required
          />
        </Field>
        <Button type="submit">Find tyre</Button>
        {lookup && <Button onClick={clearLookup}>Show full register</Button>}
      </form>

      {!lookup && (
        <div className="tyres-filters">
          <Checkbox
            label="Awaiting cost only"
            checked={awaitingCost}
            onChange={(e) => {
              setAwaitingCost(e.target.checked);
              setActed(null);
            }}
          />
          <Checkbox
            label={
              tyres.isSuccess
                ? `Codes to mark (${formatCount(tyres.data.codesToMark)})`
                : "Codes to mark"
            }
            checked={onlyCodesToMark}
            onChange={(e) => {
              setOnlyCodesToMark(e.target.checked);
              setActed(null);
            }}
          />
        </div>
      )}

      {lookup && tyres.isSuccess && rows.length > 1 && (
        <p className="tyres-lookup-note">{multiMatchNote(rows.length, lookup.code)}</p>
      )}

      {acted !== null && <p role="status">{actedMessage(acted)}</p>}

      {tyres.isPending && <p>Loading…</p>}

      {tyres.isError && (
        <Banner
          tone="critical"
          title={<h2 className="fleet-banner-heading">Tyres didn&apos;t load</h2>}
          action={<Button onClick={() => void tyres.refetch()}>Retry</Button>}
        >
          The server could not be reached. Check your connection, then retry.
        </Banner>
      )}

      {tyres.isSuccess && rows.length === 0 && <p className="fleet-note">No tyres match.</p>}

      {tyres.isSuccess && rows.length > 0 && (
        <Card padding="none">
          <TableScroll label="Tyres table">
            <table className="fleet-table">
              <thead>
                <tr>
                  <th scope="col">Code</th>
                  <th scope="col">Sidewall code</th>
                  <th scope="col">Size</th>
                  <th scope="col">Brand</th>
                  <th scope="col">Pattern</th>
                  <th scope="col">State</th>
                  <th scope="col">Location</th>
                  <th scope="col">Retreads</th>
                  <th scope="col">Received</th>
                  <th scope="col">Awaiting cost</th>
                  <th scope="col">Set cost</th>
                  {moneyVisible && <th scope="col">Purchase price</th>}
                  {moneyVisible && <th scope="col">Cost per mm</th>}
                  {moneyVisible && <th scope="col">Casing value</th>}
                  <th scope="col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((t) => (
                  <tr key={t.id}>
                    <th scope="row" data-mono="true">
                      <Link to={`/fleet/tyres/${t.id}/history`}>{t.displayCode}</Link>
                    </th>
                    <td>
                      {t.codePending ? (
                        <>
                          <p className="fleet-hint">Code not yet on the sidewall</p>
                          <MarkCodeForm
                            tyre={t}
                            tenantKey={tenantKey}
                            wholeReceipt={sharesPendingReceipt(t)}
                            onMarked={(marked) =>
                              setActed({
                                kind: "mark",
                                codes: marked
                                  .map((m) => m.displayCode)
                                  .sort((a, b) => byNaturalCode(a, b)),
                              })
                            }
                          />
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td data-mono="true">{t.sizeName ?? "—"}</td>
                    <td>{t.brandName ?? "—"}</td>
                    <td>{t.patternName ?? "—"}</td>
                    <td>{tyreStateLabel(t.state)}</td>
                    <td>{locationText(t)}</td>
                    <td data-align="right" data-mono="true">
                      {formatCount(t.retreadCount)}
                    </td>
                    <td data-nowrap="true">
                      {t.receivedDate ? asOf(t.receivedDate) : "Not received"}
                    </td>
                    <td>{t.awaitingCost ? "Yes" : "No"}</td>
                    <td>
                      {t.awaitingCost && t.receiptId !== null ? (
                        <Link to="/fleet/tyres/receipts">Price it on its receipt</Link>
                      ) : t.awaitingCost ? (
                        <CostForm
                          tyre={t}
                          tenantKey={tenantKey}
                          onSuccess={() => setActed({ kind: "cost", code: t.displayCode })}
                        />
                      ) : (
                        "—"
                      )}
                    </td>
                    {moneyVisible && (
                      <MoneyCell
                        value={t.purchasePrice}
                        basis={costSourceLabel(t.costSource ?? "UNKNOWN")}
                        currency={currency}
                      />
                    )}
                    {moneyVisible && (
                      <MoneyCell
                        value={t.randPerMm}
                        basis={rateBasisLabel(t.rateBasis ?? "UNKNOWN")}
                        currency={currency}
                      />
                    )}
                    {moneyVisible && (
                      <MoneyCell
                        value={t.casingValue}
                        basis={casingBasisLabel(t.casingBasis ?? "UNVALUED")}
                        currency={currency}
                      />
                    )}
                    <td>{rowActions(t, tenantKey, setActed)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        </Card>
      )}
    </section>
  );
}
