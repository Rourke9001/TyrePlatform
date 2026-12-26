import { type FormEvent, useId, useState } from "react";

import { COST_SOURCES, setTyreCost, type ChosenCostSource, type Tyre } from "../../api/tyres";
import type { RefusalWording } from "../../api/refusal";
import { Button } from "../../ui/Button";
import { FieldError } from "../../ui/Field";
import { Select } from "../../ui/Select";
import { TextInput } from "../../ui/TextInput";
import { priceMisshapen, priceShapeError } from "../figureShapes";
import { RefusalAlert } from "../RefusalAlert";
import { tyresKey } from "../unit/queryKeys";
import { useFormMutation } from "../useFormMutation";

const COST_WORDING: RefusalWording = {
  speakable: ["TY012", "TY013"],
  forbidden: "You do not have permission to record a tyre's cost.",
  fallback: "The cost could not be recorded. Try again, or call support if it keeps happening.",
};

export function CostForm({
  tyre,
  tenantKey,
  onSuccess,
}: {
  tyre: Tyre;
  tenantKey: string;
  onSuccess?: () => void;
}) {
  const [price, setPrice] = useState("");
  const [costSource, setCostSource] = useState<ChosenCostSource | "">("");
  const hintId = useId();
  const priceErrorId = useId();
  const sourceMissing = price.trim() !== "" && costSource === "";
  const priceBad = priceMisshapen(price);

  const cost = useFormMutation({
    mutate: (vars: { price: string; source: ChosenCostSource }) => setTyreCost(tyre.id, vars),
    invalidate: [tyresKey(tenantKey)],
    onSuccess: () => {
      setPrice("");
      setCostSource("");
      onSuccess?.();
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (price.trim() === "" || costSource === "" || priceBad) return;
    cost.submit({ price, source: costSource });
  }

  return (
    <form onSubmit={submit} className="fleet-row-form">
      <TextInput
        aria-label={`Purchase price for ${tyre.displayCode}`}
        mono
        value={price}
        onChange={(e) => setPrice(e.target.value)}
        inputMode="decimal"
        required
        aria-invalid={priceBad}
        aria-describedby={priceBad ? priceErrorId : undefined}
      />
      {priceBad && <FieldError id={priceErrorId}>{priceShapeError("price")}</FieldError>}

      <Select
        aria-label={`Cost source for ${tyre.displayCode}`}
        value={costSource}
        onChange={(e) =>
          setCostSource(COST_SOURCES.find((c) => c.value === e.target.value)?.value ?? "")
        }
        required
        aria-describedby={sourceMissing ? hintId : undefined}
        options={[{ value: "", label: "Choose a source" }, ...COST_SOURCES]}
      />
      {sourceMissing && (
        <p className="fleet-hint" id={hintId}>
          Choose where this price came from. A cost cannot be corrected once it is recorded.
        </p>
      )}

      <Button
        type="submit"
        disabled={price.trim() === "" || costSource === "" || priceBad || cost.isPending}
      >
        {cost.isPending ? "Saving…" : "Set cost"}
      </Button>

      <RefusalAlert error={cost.error} wording={COST_WORDING} />
    </form>
  );
}
