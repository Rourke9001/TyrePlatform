import { type FormEvent, useState } from "react";

import { markReceiptCodes, markTyreCode, type ReceivedTyre, type Tyre } from "../../api/tyres";
import type { RefusalWording } from "../../api/refusal";
import { Button } from "../../ui/Button";
import { TextInput } from "../../ui/TextInput";
import { RefusalAlert } from "../RefusalAlert";
import { tyresKey } from "../unit/queryKeys";
import { useFormMutation } from "../useFormMutation";

const MARK_WORDING: RefusalWording = {
  speakable: ["TY012"],
  forbidden: "You do not have permission to record a code as marked.",
  fallback: "The marking could not be recorded. Try again, or call support if it keeps happening.",
};

interface MarkVars {
  wholeReceipt: boolean;
  markedOn?: string;
}

export function MarkCodeForm({
  tyre,
  tenantKey,
  wholeReceipt,
  onMarked,
}: {
  tyre: Tyre;
  tenantKey: string;
  wholeReceipt: boolean;
  onMarked: (marked: ReceivedTyre[]) => void;
}) {
  const [markedOn, setMarkedOn] = useState("");
  const [sentWhole, setSentWhole] = useState(false);

  const mark = useFormMutation<MarkVars, ReceivedTyre[]>({
    mutate: (vars) => {
      const body = vars.markedOn === undefined ? {} : { markedOn: vars.markedOn };
      return vars.wholeReceipt && tyre.receiptId !== null
        ? markReceiptCodes(tyre.receiptId, body)
        : markTyreCode(tyre.id, body);
    },
    invalidate: [tyresKey(tenantKey)],
    onSuccess: (marked) => {
      setMarkedOn("");
      onMarked(marked);
    },
  });

  function send(whole: boolean) {
    setSentWhole(whole);
    mark.submit(markedOn === "" ? { wholeReceipt: whole } : { wholeReceipt: whole, markedOn });
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    send(false);
  }

  return (
    <form onSubmit={submit} className="fleet-row-form">
      <TextInput
        type="date"
        aria-label={`Marked on for ${tyre.displayCode}`}
        value={markedOn}
        onChange={(e) => setMarkedOn(e.target.value)}
      />
      <Button type="submit" disabled={mark.isPending}>
        {mark.isPending && !sentWhole ? "Recording…" : "Record as marked"}
      </Button>
      {wholeReceipt && (
        <Button disabled={mark.isPending} onClick={() => send(true)}>
          {mark.isPending && sentWhole ? "Recording…" : "Record the whole receipt as marked"}
        </Button>
      )}
      <RefusalAlert error={mark.error} wording={MARK_WORDING} />
    </form>
  );
}
