import { type FormEvent, useState } from "react";
import { Link } from "react-router";

import { getDevTenantId } from "../../api/devTenant";
import { type Money, moneyText, useCurrency } from "../../api/money";
import {
  isDisposed,
  type Destination,
  type Tyre,
  type TyreRegister,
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
import { Load } from "../../office/Load";
import { theTyres } from "../../office/reads";
import { useTenantDate } from "../../time/tenantTime";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { Checkbox } from "../../ui/Checkbox";
import { EmptyState } from "../../ui/EmptyState";
import { Field } from "../../ui/Field";
import { PlusIcon } from "../../ui/icons/Plus";
import { RefreshIcon } from "../../ui/icons/Refresh";
import { TyreIcon } from "../../ui/icons/Tyre";
import { PageHeader } from "../../ui/PageHeader";
import { TextInput } from "../../ui/TextInput";
import { TableScroll } from "../../ui/DataTable";
import { byNaturalCode } from "../../format/naturalOrder";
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
  const canLogRetread = useCan("LogRetread");
  const asOf = useTenantDate();

  const [awaitingCost, setAwaitingCost] = useState(false);
  const [onlyCodesToMark, setOnlyCodesToMark] = useState(false);
  const [codeInput, setCodeInput] = useState("");
  const [dateInput, setDateInput] = useState("");
  const [lookup, setLookup] = useState<{ code: string; codeAsOfDate: string } | null>(null);
  const [acted, setActed] = useState<ActedOn | null>(null);

  const filters: TyreRegisterFilters = lookup ?? { awaitingCost, onlyCodesToMark };

  const tyres = theTyres(filters);
  const hiding =
    lookup === null
      ? [awaitingCost && "Awaiting cost only", onlyCodesToMark && "Codes to mark"].filter(
          (name) => name !== false,
        )
      : [`Code ${lookup.code} on ${asOf(lookup.codeAsOfDate)}`];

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

  function clearFilters() {
    clearLookup();
    setAwaitingCost(false);
    setOnlyCodesToMark(false);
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
              <>
                Codes to mark
                <Load of={tyres} beside>
                  {(register) => register && ` (${formatCount(register.codesToMark)})`}
                </Load>
              </>
            }
            checked={onlyCodesToMark}
            onChange={(e) => {
              setOnlyCodesToMark(e.target.checked);
              setActed(null);
            }}
          />
        </div>
      )}

      {lookup && (
        <Load of={tyres} beside>
          {(register) =>
            register !== null &&
            register.tyres.length > 1 && (
              <p className="tyres-lookup-note">
                {multiMatchNote(register.tyres.length, lookup.code)}
              </p>
            )
          }
        </Load>
      )}

      {acted !== null && <p role="status">{actedMessage(acted)}</p>}

      <Load of={tyres}>
        {(register) =>
          register.tyres.length > 0 ? (
            <Register {...register} onActed={setActed} />
          ) : hiding.length > 0 ? (
            <EmptyState
              kind="nothing matches"
              hiding={hiding}
              onClear={clearFilters}
              headingLevel={2}
            />
          ) : (
            <EmptyState
              kind="nothing yet"
              icon={TyreIcon}
              title="No tyres yet"
              headingLevel={2}
              action={<Button to="/fleet/tyres/new">Receive tyres</Button>}
            />
          )
        }
      </Load>
    </section>
  );
}

function Register({
  tyres,
  moneyVisible,
  onActed,
}: TyreRegister & { onActed: (acted: ActedOn) => void }) {
  const tenantKey = getDevTenantId() ?? "default";
  const currency = useCurrency();
  const asOf = useTenantDate();

  function sharesPendingReceipt(t: Tyre): boolean {
    return (
      t.receiptId !== null &&
      tyres.some((o) => o.id !== t.id && o.codePending && o.receiptId === t.receiptId)
    );
  }

  return (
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
            {tyres.map((t) => (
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
                          onActed({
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
                <td data-nowrap="true">{t.receivedDate ? asOf(t.receivedDate) : "Not received"}</td>
                <td>{t.awaitingCost ? "Yes" : "No"}</td>
                <td>
                  {t.awaitingCost && t.receiptId !== null ? (
                    <Link to="/fleet/tyres/receipts">Price it on its receipt</Link>
                  ) : t.awaitingCost ? (
                    <CostForm
                      tyre={t}
                      tenantKey={tenantKey}
                      onSuccess={() => onActed({ kind: "cost", code: t.displayCode })}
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
                <td>{rowActions(t, tenantKey, onActed)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
    </Card>
  );
}
