import { type FormEvent, useId, useState } from "react";

import { DISPOSALS, disposeTyre, type Disposal, type Tyre } from "../../api/tyres";
import type { RefusalWording } from "../../api/refusal";
import { Button } from "../../ui/Button";
import { FieldError } from "../../ui/Field";
import { Select } from "../../ui/Select";
import { TextInput } from "../../ui/TextInput";
import { useFocusInvalid } from "../../ui/useFocusInvalid";
import { priceMisshapen, priceShapeError } from "../figureShapes";
import { RefusalAlert } from "../RefusalAlert";
import { tyresKey } from "../unit/queryKeys";
import { useFormMutation } from "../useFormMutation";

const DISPOSE_WORDING: RefusalWording = {
  speakable: ["TY012"],
  forbidden: "You do not have permission to dispose of a tyre.",
  fallback: "The tyre could not be disposed of. Try again, or call support if it keeps happening.",
};

const BLANK_PROCEEDS = "Proceeds are required before a sale can be recorded.";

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
  const [proceeds, setProceeds] = useState("");
  const [refused, setRefused] = useState("");
  const proceedsErrorId = useId();
  const proceedsBad = priceMisshapen(proceeds);
  const focusInvalid = useFocusInvalid();
  const offered = DISPOSALS.filter((d) => tyre.disposals.includes(d.value));

  const dispose = useFormMutation({
    mutate: (vars: { disposal: Disposal; reason?: string; proceeds?: string }) =>
      disposeTyre(tyre.id, vars),
    invalidate: [tyresKey(tenantKey)],
    onSuccess: () => {
      setDisposal("");
      setReason("");
      setProceeds("");
      onSuccess?.();
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (disposal === "") return;
    if (disposal === "SOLD" && proceeds.trim() === "") {
      setRefused(BLANK_PROCEEDS);
      return;
    }
    setRefused("");
    if (disposal === "SOLD" && proceedsBad) {
      focusInvalid(e.currentTarget);
      return;
    }
    dispose.submit({
      disposal,
      reason: disposal === "SCRAPPED" ? reason : undefined,
      proceeds: disposal === "SOLD" ? proceeds.trim() : undefined,
    });
  }

  return (
    <form onSubmit={submit} className="fleet-row-form">
      <Select
        aria-label={`Disposal for ${tyre.displayCode}`}
        value={disposal}
        onChange={(e) => setDisposal(e.target.value as Disposal | "")}
        options={[{ value: "", label: "Choose…" }, ...offered]}
      />

      {disposal === "SCRAPPED" && (
        <TextInput
          aria-label={`Reason for ${tyre.displayCode}`}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          required
        />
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

      <Button type="submit" disabled={disposal === "" || dispose.isPending}>
        {dispose.isPending ? "Disposing…" : "Dispose"}
      </Button>

      <RefusalAlert message={refused} />
      <RefusalAlert error={dispose.error} wording={DISPOSE_WORDING} />
    </form>
  );
}
