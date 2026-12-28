import { useRef, useState, type FormEvent } from "react";

import { formatMoney, useCurrency, type Money } from "../../api/money";
import { recordReceiptInvoice, type MoveResult, type OpenReceipt } from "../../api/receipts";
import { useTenantDate } from "../../time/tenantTime";
import { Button } from "../../ui/Button";
import { CannotBeUndone } from "../../ui/CannotBeUndone";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { Field } from "../../ui/Field";
import { TextInput } from "../../ui/TextInput";
import { useFocusInvalid } from "../../ui/useFocusInvalid";
import { Whole } from "../../ui/Whole";
import { priceMisshapen, priceShapeError, withoutLeadingZeros } from "../figureShapes";
import { RefusalAlert } from "../RefusalAlert";
import { openReceiptsKey, tyresKey } from "../unit/queryKeys";
import { useFormMutation } from "../useFormMutation";
import { ForEachTyre, NoneLeft } from "./ReceiptTyres";
import { RECEIPT_WORDING } from "./receiptWords";

interface InvoiceBody {
  price: string;
  invoiceNumber?: string;
  invoiceDate?: string;
}

function InvoiceTyped({ number, date }: { number?: string; date?: string }) {
  const asDate = useTenantDate();
  if (number === undefined && date === undefined) return "No invoice number or date.";
  return (
    <>
      {number === undefined ? (
        "No invoice number"
      ) : (
        <>
          Invoice number <Whole>{number}</Whole>
        </>
      )}
      ,{" "}
      {date === undefined ? (
        "no date"
      ) : (
        <>
          dated <Whole>{asDate(date)}</Whole>
        </>
      )}
      .
    </>
  );
}

export function InvoiceForm({
  receipt,
  tenantKey,
  onRecorded,
}: {
  receipt: OpenReceipt;
  tenantKey: string;
  onRecorded: (result: MoveResult) => void;
}) {
  const [price, setPrice] = useState("");
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [invoiceDate, setInvoiceDate] = useState("");
  const [refused, setRefused] = useState("");
  const [asked, setAsked] = useState<InvoiceBody | null>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const currency = useCurrency();
  const asDate = useTenantDate();

  const record = useFormMutation<InvoiceBody, MoveResult>({
    mutate: (body) => recordReceiptInvoice(receipt.id, body),
    invalidate: [openReceiptsKey(tenantKey), tyresKey(tenantKey)],
    onSuccess: (result) => {
      setAsked(null);
      onRecorded(result);
    },
  });

  const priceBad = priceMisshapen(price);
  const focusInvalid = useFocusInvalid();

  function submit(e: FormEvent) {
    e.preventDefault();
    if (price.trim() === "") {
      setRefused("Enter the unit price from the invoice.");
      return;
    }
    setRefused("");
    if (priceBad) {
      focusInvalid(e.currentTarget);
      return;
    }
    const body: InvoiceBody = { price: withoutLeadingZeros(price) };
    if (invoiceNumber.trim() !== "") body.invoiceNumber = invoiceNumber.trim();
    if (invoiceDate !== "") body.invoiceDate = invoiceDate;
    record.reset();
    setAsked(body);
  }

  const id = (field: string) => `${field}-${receipt.id}`;
  return (
    <>
      <form onSubmit={submit} className="fleet-row-form fleet-invoice">
        <Field label="Unit price" error={priceBad ? priceShapeError("price") : undefined}>
          <TextInput
            id={id("invoicePrice")}
            name="price"
            mono
            inputMode="decimal"
            autoComplete="off"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            required
          />
        </Field>
        <Field label="Invoice number (optional)">
          <TextInput
            id={id("invoiceNumber")}
            name="invoiceNumber"
            mono
            autoComplete="off"
            spellCheck={false}
            value={invoiceNumber}
            onChange={(e) => setInvoiceNumber(e.target.value)}
          />
        </Field>
        <Field label="Invoice date (optional)">
          <TextInput
            id={id("invoiceDate")}
            name="invoiceDate"
            type="date"
            autoComplete="off"
            value={invoiceDate}
            onChange={(e) => setInvoiceDate(e.target.value)}
          />
        </Field>
        <Button ref={saveButton} type="submit">
          Save invoice
        </Button>
        <RefusalAlert message={refused} />
      </form>
      {asked !== null && (
        <ConfirmDialog
          open
          title={
            <>
              Save the invoice for the delivery of <Whole>{asDate(receipt.receivedDate)}</Whole>?
            </>
          }
          action="Save invoice"
          keep="Go back"
          busy={record.isPending}
          refusal={<RefusalAlert error={record.error} wording={RECEIPT_WORDING} />}
          onConfirm={() => record.submit(asked)}
          onClose={() => setAsked(null)}
          returnTo={saveButton}
        >
          {receipt.inFleet === 0 ? (
            <>
              <p>
                <NoneLeft receipt={receipt} />, so{" "}
                {asked.invoiceDate === undefined ? "the price is" : "the price and the date are"}{" "}
                not kept.
              </p>
              <p>
                {asked.invoiceNumber === undefined ? (
                  "The delivery is closed."
                ) : (
                  <>
                    Invoice number <Whole>{asked.invoiceNumber}</Whole> is kept, and the delivery is
                    closed.
                  </>
                )}{" "}
                <CannotBeUndone />
              </p>
            </>
          ) : (
            <>
              <p>
                <ForEachTyre what={formatMoney(asked.price as Money, currency)} receipt={receipt} />
                {receipt.quantity > 1 && " Check that it is not the invoice's total."}
              </p>
              <p>
                <InvoiceTyped number={asked.invoiceNumber} date={asked.invoiceDate} />{" "}
                <CannotBeUndone />
              </p>
            </>
          )}
        </ConfirmDialog>
      )}
    </>
  );
}
