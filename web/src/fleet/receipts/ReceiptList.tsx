import { useRef, useState } from "react";

import { getDevTenantId } from "../../api/devTenant";
import { formatMoney, moneyText, useCurrency } from "../../api/money";
import {
  applyReceiptListPrice,
  keepReceiptEstimate,
  type MoveResult,
  type OpenReceipt,
} from "../../api/receipts";
import { Load } from "../../office/Load";
import { theReceipts } from "../../office/reads";
import { useTenantDate } from "../../time/tenantTime";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { EmptyState } from "../../ui/EmptyState";
import { PageHeader } from "../../ui/PageHeader";
import { TableScroll } from "../../ui/DataTable";
import { Whole } from "../../ui/Whole";
import { receiptStateLabel } from "../../domain/vocabulary";
import { RefusalAlert } from "../RefusalAlert";
import { openReceiptsKey, tyresKey } from "../unit/queryKeys";
import { useFormMutation } from "../useFormMutation";
import { InvoiceForm } from "./InvoiceForm";
import { ForEachTyre, NoneLeft, ReceiptCodes } from "./ReceiptTyres";
import { moveMessage, RECEIPT_WORDING } from "./receiptWords";
import "../fleet.css";

function EstimateKept({ receipt, price }: { receipt: OpenReceipt; price: string | null }) {
  if (receipt.inFleet === 0) {
    return (
      <>
        <NoneLeft receipt={receipt} />.
      </>
    );
  }
  if (receipt.inFleet < receipt.quantity) {
    return <ForEachTyre what={price ?? "The estimate stays"} receipt={receipt} />;
  }
  const codes = <ReceiptCodes displayCodes={receipt.displayCodes} />;
  if (price === null) return <>The estimate stays for {codes}.</>;
  return (
    <>
      <strong>{price} a tyre</strong>, {codes}.
    </>
  );
}

function ReceiptRow({
  receipt,
  tenantKey,
  moneyVisible,
  onMoved,
}: {
  receipt: OpenReceipt;
  tenantKey: string;
  moneyVisible: boolean;
  onMoved: (message: string) => void;
}) {
  const asDate = useTenantDate();
  const currency = useCurrency();
  const [invoicing, setInvoicing] = useState(false);
  const [keeping, setKeeping] = useState(false);
  const keepButton = useRef<HTMLButtonElement>(null);
  const invalidate = [openReceiptsKey(tenantKey), tyresKey(tenantKey)];
  const estimated = receipt.priceState === "ESTIMATED";

  const listPrice = useFormMutation<void, MoveResult>({
    mutate: () => applyReceiptListPrice(receipt.id),
    invalidate,
    onSuccess: (result) => onMoved(moveMessage("list-price", result)),
  });
  const keep = useFormMutation<void, void>({
    mutate: () => keepReceiptEstimate(receipt.id),
    invalidate,
    onSuccess: () => {
      setKeeping(false);
      onMoved("Estimate kept. This receipt's price is final.");
    },
  });

  const codes = receipt.displayCodes.join(", ");
  const quantity =
    receipt.inFleet === receipt.quantity
      ? String(receipt.quantity)
      : `${String(receipt.quantity)}, ${String(receipt.inFleet)} in the fleet`;
  return (
    <tr>
      <th scope="row" data-mono="true">
        {codes}
      </th>
      <td data-nowrap="true">{asDate(receipt.receivedDate)}</td>
      <td>{receipt.depotName ?? "Not recorded"}</td>
      <td data-mono="true">{receipt.sizeName}</td>
      <td>{receipt.brandName ?? "No brand"}</td>
      <td>{receipt.patternName}</td>
      <td>{quantity}</td>
      <td data-align="right" data-mono="true">
        {moneyText(receipt.unitPrice, moneyVisible, currency)}
      </td>
      <td>{receiptStateLabel(receipt.priceState)}</td>
      <td>
        <div className="fleet-row-form">
          <Button aria-expanded={invoicing} onClick={() => setInvoicing((open) => !open)}>
            Record invoice
          </Button>
          {receipt.priceState === "UNPRICED" && (
            <Button disabled={listPrice.isPending} onClick={() => listPrice.submit(undefined)}>
              Apply list price
            </Button>
          )}
          {estimated && (
            <Button
              ref={keepButton}
              onClick={() => {
                keep.reset();
                setKeeping(true);
              }}
            >
              Keep the estimate
            </Button>
          )}
        </div>
        {invoicing && (
          <InvoiceForm
            receipt={receipt}
            tenantKey={tenantKey}
            onRecorded={(result) => onMoved(moveMessage("invoice", result))}
          />
        )}
        <RefusalAlert error={listPrice.error} wording={RECEIPT_WORDING} />
        {!keeping && <RefusalAlert error={keep.error} wording={RECEIPT_WORDING} />}
        <ConfirmDialog
          open={keeping}
          title={
            <>
              Keep the estimate for the delivery of <Whole>{asDate(receipt.receivedDate)}</Whole>?
            </>
          }
          action="Keep the estimate"
          keep="Go back"
          cannotBeUndone
          busy={keep.isPending}
          refusal={<RefusalAlert error={keep.error} wording={RECEIPT_WORDING} />}
          onConfirm={() => keep.submit(undefined)}
          onClose={() => setKeeping(false)}
          returnTo={keepButton}
        >
          <p>
            <EstimateKept
              receipt={receipt}
              price={
                moneyVisible && receipt.unitPrice !== null
                  ? formatMoney(receipt.unitPrice, currency)
                  : null
              }
            />
          </p>
          <p>No invoice can be recorded afterwards.</p>
        </ConfirmDialog>
      </td>
    </tr>
  );
}

export function ReceiptList() {
  const tenantKey = getDevTenantId() ?? "default";
  const [moved, setMoved] = useState<string | null>(null);

  return (
    <section aria-labelledby="receipts-heading" className="fleet-page tr-stack">
      <PageHeader
        title="Receipts"
        headingId="receipts-heading"
        back={{ label: "Back to register", to: "/fleet/tyres" }}
      />

      {moved !== null && <p role="status">{moved}</p>}

      <Load of={theReceipts()}>
        {({ receipts, moneyVisible }) =>
          receipts.length === 0 ? (
            <EmptyState
              kind="nothing to do"
              title="No receipts are waiting for their price."
              headingLevel={2}
            />
          ) : (
            <Card padding="none">
              <TableScroll label="Receipts table">
                <table className="fleet-table">
                  <thead>
                    <tr>
                      <th scope="col">Codes</th>
                      <th scope="col">Received</th>
                      <th scope="col">Depot</th>
                      <th scope="col">Size</th>
                      <th scope="col">Brand</th>
                      <th scope="col">Pattern</th>
                      <th scope="col">Quantity</th>
                      <th scope="col" data-align="right">
                        Unit price
                      </th>
                      <th scope="col">State</th>
                      <th scope="col">Price it</th>
                    </tr>
                  </thead>
                  <tbody>
                    {receipts.map((r) => (
                      <ReceiptRow
                        key={r.id}
                        receipt={r}
                        tenantKey={tenantKey}
                        moneyVisible={moneyVisible}
                        onMoved={setMoved}
                      />
                    ))}
                  </tbody>
                </table>
              </TableScroll>
            </Card>
          )
        }
      </Load>
    </section>
  );
}
