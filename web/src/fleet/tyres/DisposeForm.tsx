import { type FormEvent, type ReactNode, useId, useRef, useState } from "react";

import { formatMoney, useCurrency, type Money } from "../../api/money";
import { DISPOSALS, disposeTyre, type Disposal, type Tyre } from "../../api/tyres";
import type { RefusalWording } from "../../api/refusal";
import { Button } from "../../ui/Button";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { FieldError } from "../../ui/Field";
import { Select } from "../../ui/Select";
import { TextInput } from "../../ui/TextInput";
import { useFocusInvalid } from "../../ui/useFocusInvalid";
import { Whole } from "../../ui/Whole";
import { priceMisshapen, priceShapeError, withoutLeadingZeros } from "../figureShapes";
import { RefusalAlert } from "../RefusalAlert";
import { tyresKey } from "../unit/queryKeys";
import { useFormMutation } from "../useFormMutation";

const DISPOSE_WORDING: RefusalWording = {
  speakable: ["TY012"],
  forbidden: "You do not have permission to dispose of a tyre.",
  fallback: "The tyre could not be disposed of. Try again, or call support if it keeps happening.",
};

const BLANK_PROCEEDS = "Proceeds are required before a sale can be recorded.";

interface DisposalBody {
  disposal: Disposal;
  reason?: string;
  proceeds?: string;
}

const QUESTIONS: Record<Disposal, { title: (tyre: ReactNode) => ReactNode; action: string }> = {
  SCRAPPED: { title: (tyre) => <>Scrap {tyre}?</>, action: "Scrap tyre" },
  SOLD: { title: (tyre) => <>Record {tyre} as sold?</>, action: "Record as sold" },
  LOST: { title: (tyre) => <>Record {tyre} as lost?</>, action: "Record as lost" },
};

export function DisposeForm({
  tyre,
  tenantKey,
  onSuccess,
}: {
  tyre: Tyre;
  tenantKey: string;
  onSuccess?: () => void;
}) {
  const [disposal, setDisposal] = useState<Disposal | "">("");
  const [reason, setReason] = useState("");
  const [reasonMissing, setReasonMissing] = useState(false);
  const [proceeds, setProceeds] = useState("");
  const [refused, setRefused] = useState("");
  const [asked, setAsked] = useState<DisposalBody | null>(null);
  const disposeButton = useRef<HTMLButtonElement>(null);
  const currency = useCurrency();
  const reasonErrorId = useId();
  const proceedsErrorId = useId();
  const proceedsBad = priceMisshapen(proceeds);
  const focusInvalid = useFocusInvalid();
  const offered = DISPOSALS.filter((d) => tyre.disposals.includes(d.value));

  const dispose = useFormMutation({
    mutate: (body: DisposalBody) => disposeTyre(tyre.id, body),
    invalidate: [tyresKey(tenantKey)],
    onSuccess: () => {
      setAsked(null);
      setDisposal("");
      setReason("");
      setProceeds("");
      onSuccess?.();
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (disposal === "") return;
    dispose.reset();
    if (disposal === "SOLD" && proceeds.trim() === "") {
      setRefused(BLANK_PROCEEDS);
      return;
    }
    setRefused("");
    if (disposal === "SCRAPPED" && reason.trim() === "") {
      setReasonMissing(true);
      focusInvalid(e.currentTarget);
      return;
    }
    if (disposal === "SOLD" && proceedsBad) {
      focusInvalid(e.currentTarget);
      return;
    }
    setAsked({
      disposal,
      reason: disposal === "SCRAPPED" ? reason : undefined,
      proceeds: disposal === "SOLD" ? withoutLeadingZeros(proceeds) : undefined,
    });
  }

  return (
    <>
      <form onSubmit={submit} className="fleet-row-form">
        <Select
          aria-label={`Disposal for ${tyre.displayCode}`}
          value={disposal}
          onChange={(e) => setDisposal(e.target.value as Disposal | "")}
          options={[{ value: "", label: "Choose…" }, ...offered]}
        />

        {disposal === "SCRAPPED" && (
          <>
            <TextInput
              aria-label={`Reason for ${tyre.displayCode}`}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                setReasonMissing(false);
              }}
              required
              aria-invalid={reasonMissing}
              aria-describedby={reasonMissing ? reasonErrorId : undefined}
            />
            {reasonMissing && (
              <FieldError id={reasonErrorId}>Give a reason for scrapping it.</FieldError>
            )}
          </>
        )}

        {disposal === "SOLD" && (
          <>
            <TextInput
              aria-label={`Proceeds for ${tyre.displayCode}`}
              mono
              value={proceeds}
              onChange={(e) => setProceeds(e.target.value)}
              inputMode="decimal"
              required
              aria-invalid={proceedsBad}
              aria-describedby={proceedsBad ? proceedsErrorId : undefined}
            />
            {proceedsBad && (
              <FieldError id={proceedsErrorId}>{priceShapeError("proceeds")}</FieldError>
            )}
          </>
        )}

        <Button ref={disposeButton} type="submit" disabled={disposal === ""}>
          Dispose
        </Button>

        <RefusalAlert message={refused} />
        {asked === null && <RefusalAlert error={dispose.error} wording={DISPOSE_WORDING} />}
      </form>
      {asked !== null && (
        <ConfirmDialog
          open
          title={QUESTIONS[asked.disposal].title(<Whole>{tyre.displayCode}</Whole>)}
          action={QUESTIONS[asked.disposal].action}
          keep="Keep it"
          tone="danger"
          cannotBeUndone
          busy={dispose.isPending}
          refusal={<RefusalAlert error={dispose.error} wording={DISPOSE_WORDING} />}
          onConfirm={() => dispose.submit(asked)}
          onClose={() => setAsked(null)}
          returnTo={disposeButton}
        >
          {asked.reason !== undefined && <p>Reason: {asked.reason.trim()}</p>}
          {asked.proceeds !== undefined && (
            <p>Sold for {formatMoney(asked.proceeds as Money, currency)}.</p>
          )}
          <p>It leaves the fleet. Its history stays.</p>
        </ConfirmDialog>
      )}
    </>
  );
}
