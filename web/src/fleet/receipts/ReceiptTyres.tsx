import type { OpenReceipt } from "../../api/receipts";
import { plural } from "../../format/numbers";
import { Whole } from "../../ui/Whole";

export function ReceiptCodes({ displayCodes: codes }: Pick<OpenReceipt, "displayCodes">) {
  const first = <Whole>{codes[0]}</Whole>;
  if (codes.length === 1) return first;
  return (
    <>
      {first} to <Whole>{codes[codes.length - 1]}</Whole>
    </>
  );
}

export function ForEachTyre({ what, receipt }: { what: string; receipt: OpenReceipt }) {
  const { quantity, inFleet, displayCodes } = receipt;
  const tyres = plural(inFleet, "tyre", "tyres");
  const codes = <ReceiptCodes displayCodes={displayCodes} />;
  if (inFleet === quantity) {
    return (
      <>
        <strong>
          {what} for {quantity === 1 ? tyres : `each of ${tyres}`}
        </strong>
        , {codes}.
      </>
    );
  }
  return (
    <>
      <strong>
        {what} for {inFleet === 1 ? `the ${tyres}` : `each of the ${tyres}`}
      </strong>{" "}
      still in the fleet, of {codes}.
    </>
  );
}

export function NoneLeft({ receipt: { quantity, displayCodes } }: { receipt: OpenReceipt }) {
  const codes = <ReceiptCodes displayCodes={displayCodes} />;
  if (quantity === 1) return <>{codes} is no longer in the fleet</>;
  return <>None of {codes} is still in the fleet</>;
}
