import { type FormEvent, useState } from "react";

import { getDevTenantId } from "../../api/devTenant";
import type { Tyre } from "../../api/tyres";
import {
  fitTyre,
  type MountOrientation,
  type NewFitment,
  type Unit,
  type UnitPosition,
} from "../../api/units";
import type { RefusalWording } from "../../api/refusal";
import { Load } from "../../office/Load";
import { theTyresInStock } from "../../office/reads";
import { useTenantToday } from "../../time/tenantTime";
import { Button } from "../../ui/Button";
import { Field } from "../../ui/Field";
import { Select } from "../../ui/Select";
import { TextInput } from "../../ui/TextInput";
import { useFocusInvalid } from "../../ui/useFocusInvalid";
import { treadMisshapen, TREAD_SHAPE_ERROR } from "../figureShapes";
import { OccurredOnFields } from "../OccurredOnFields";
import { askWhy, occurredOnBody, WHY_REQUIRED } from "../occurredOn";
import { RefusalAlert } from "../RefusalAlert";
import { useFormMutation } from "../useFormMutation";
import type { ActedSummary } from "./PositionPanel";
import { readRequiredOdometer } from "./odometer";
import { useUnitLabels } from "../../units/units";
import { fitmentRefreshKeys } from "./queryKeys";
import { MOUNT_ORIENTATIONS } from "./vocabulary";

const FIT_WORDING: RefusalWording = {
  speakable: ["TY009", "TY012", "TY014", "TY040", "position_occupied", "tyre_already_fitted"],
  forbidden: "You do not have permission to fit a tyre.",
  fallback: "The tyre could not be fitted. Try again, or call support if it keeps happening.",
};

export function FitForm({
  unit,
  position,
  onActed,
  onRefused,
}: {
  unit: Unit;
  position: UnitPosition;
  onActed: (summary: ActedSummary) => void;
  onRefused: (message: string) => void;
}) {
  const tenantKey = getDevTenantId() ?? "default";
  const labels = useUnitLabels();

  const [tyreId, setTyreId] = useState("");
  const [fitTread, setFitTread] = useState("");
  const [orientation, setOrientation] = useState<MountOrientation>("UNKNOWN");
  const [fitOdometer, setFitOdometer] = useState("");
  const [day, setDay] = useState("");
  const [why, setWhy] = useState("");
  const treadBad = treadMisshapen(fitTread);
  const focusInvalid = useFocusInvalid();
  const today = useTenantToday();

  const fit = useFormMutation({
    mutate: ({ code, body }: { code: string; body: NewFitment }) =>
      fitTyre(unit.id, body).then((fitted) => ({ code, ...fitted })),
    invalidate: fitmentRefreshKeys(tenantKey, [unit.id]),
    onSuccess: ({ code, fitmentId, warnings }) => {
      onActed({ kind: "fit", code, fitmentId, warnings });
      setTyreId("");
      setFitTread("");
      setFitOdometer("");
      setDay("");
      setWhy("");
    },
  });

  function submitFit(e: FormEvent, tyre: Tyre | undefined) {
    e.preventDefault();
    if (tyre === undefined || fitTread.trim() === "") return;
    if (treadBad) {
      onRefused("");
      focusInvalid(e.currentTarget);
      return;
    }
    const odometer = unit.hasOdometer
      ? readRequiredOdometer(fitOdometer, labels)
      : { km: undefined };
    if ("refusal" in odometer) {
      onRefused(odometer.refusal);
      return;
    }
    const occurred = occurredOnBody(day, why, today);
    if ("missingReason" in occurred) {
      onRefused(WHY_REQUIRED);
      return;
    }
    onRefused("");
    fit.submit({
      code: tyre.displayCode,
      body: {
        tyreId: tyre.id,
        positionId: position.id,
        treadMm: fitTread.trim(),
        mountOrientation: orientation,
        odometer: odometer.km,
        occurredOn: occurred.body.occurredOn,
        reason: occurred.body.backdateReason,
      },
    });
  }

  const form = (tyre: Tyre | undefined) => (
    <form className="unit-form" onSubmit={(e) => submitFit(e, tyre)}>
      <Load of={theTyresInStock()}>
        {(stock) => (
          <Field label="Tyre">
            <Select
              id={`fit-tyre-${position.id}`}
              value={tyre?.id ?? ""}
              onChange={(e) => setTyreId(e.target.value)}
              options={[
                { value: "", label: "Choose…" },
                ...stock.map((t) => ({ value: t.id, label: t.displayCode })),
              ]}
            />
          </Field>
        )}
      </Load>

      <Field label="Tread (mm)" error={treadBad ? TREAD_SHAPE_ERROR : undefined}>
        <TextInput
          id={`fit-tread-${position.id}`}
          inputMode="decimal"
          mono
          value={fitTread}
          onChange={(e) => setFitTread(e.target.value)}
          required
        />
      </Field>

      <div role="radiogroup" aria-label="Mount orientation" className="unit-radios">
        {MOUNT_ORIENTATIONS.map((o) => (
          <label key={o.value}>
            <input
              type="radio"
              name={`orientation-${position.id}`}
              value={o.value}
              checked={orientation === o.value}
              onChange={() => setOrientation(o.value)}
            />
            {o.label}
          </label>
        ))}
      </div>

      {unit.hasOdometer && (
        <Field label="Odometer">
          <TextInput
            id={`fit-odometer-${position.id}`}
            inputMode="numeric"
            mono
            value={fitOdometer}
            onChange={(e) => setFitOdometer(e.target.value)}
            required
          />
        </Field>
      )}

      <OccurredOnFields
        idPrefix={`fit-${position.id}`}
        day={day}
        onDay={setDay}
        why={why}
        onWhy={setWhy}
        today={today}
        ask={askWhy(day, today, fit.error)}
      />

      <Button variant="primary" type="submit" disabled={tyre === undefined || fit.isPending}>
        {fit.isPending ? "Fitting…" : "Fit tyre"}
      </Button>

      <RefusalAlert error={fit.error} wording={FIT_WORDING} />
    </form>
  );

  return (
    <Load of={theTyresInStock()} beside quietWhileLoading>
      {(stock) => form(stock?.find((t) => t.id === tyreId))}
    </Load>
  );
}
