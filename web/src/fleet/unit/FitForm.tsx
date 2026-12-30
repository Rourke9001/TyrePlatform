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
import { useTenantToday } from "../../time/useTenantToday";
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

const leftStock = (code: string) =>
  `${code} is no longer listed in stock. Choose another tyre, enter its tread and say where its mark is.`;
const whereIsTheMark = (code: string) =>
  `Say where the mark of ${code} is: outboard, inboard or unknown.`;

interface Picked {
  tyre?: Tyre;
  tread: string;
  orientation?: MountOrientation;
}

const NOTHING: Picked = { tread: "", orientation: "UNKNOWN" };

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

  const [picked, setPicked] = useState(NOTHING);
  const [fitOdometer, setFitOdometer] = useState("");
  const [day, setDay] = useState("");
  const [why, setWhy] = useState("");
  const treadBad = treadMisshapen(picked.tread);
  const focusInvalid = useFocusInvalid();
  const today = useTenantToday();

  const fit = useFormMutation({
    mutate: ({ code, body }: { code: string; body: NewFitment }) =>
      fitTyre(unit.id, body).then((fitted) => ({ code, ...fitted })),
    invalidate: fitmentRefreshKeys(tenantKey, [unit.id]),
    onSuccess: ({ code, fitmentId, warnings }) => {
      onActed({ kind: "fit", code, fitmentId, warnings });
      setPicked(NOTHING);
      setFitOdometer("");
      setDay("");
      setWhy("");
    },
  });

  function choose(tyre: Tyre | undefined) {
    const orientation = picked.orientation === "UNKNOWN" ? picked.orientation : undefined;
    setPicked(picked.tyre === undefined ? { ...picked, tyre } : { tyre, tread: "", orientation });
  }

  function submitFit(e: FormEvent, stock: Tyre[] | null) {
    e.preventDefault();
    const { tyre: chosen, orientation } = picked;
    if (stock === null || chosen === undefined || picked.tread.trim() === "") return;
    const tyre = stock.find((t) => t.id === chosen.id);
    if (tyre === undefined) {
      onRefused(leftStock(chosen.displayCode));
      return;
    }
    if (treadBad) {
      onRefused("");
      focusInvalid(e.currentTarget);
      return;
    }
    if (orientation === undefined) {
      fit.reset();
      onRefused(whereIsTheMark(tyre.displayCode));
      e.currentTarget.querySelector<HTMLElement>("[type=radio]")?.focus();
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
        treadMm: picked.tread.trim(),
        mountOrientation: orientation,
        odometer: odometer.km,
        occurredOn: occurred.body.occurredOn,
        reason: occurred.body.backdateReason,
      },
    });
  }

  const form = (inStock: Tyre[] | null) => (
    <form className="unit-form" onSubmit={(e) => submitFit(e, inStock)}>
      <Load of={theTyresInStock()}>
        {(stock) => (
          <Field label="Tyre">
            <Select
              id={`fit-tyre-${position.id}`}
              value={picked.tyre?.id ?? ""}
              onChange={(e) => choose(stock.find((t) => t.id === e.target.value))}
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
          value={picked.tread}
          onChange={(e) => setPicked({ ...picked, tread: e.target.value })}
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
              checked={picked.orientation === o.value}
              onChange={() => setPicked({ ...picked, orientation: o.value })}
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

      <Button
        variant="primary"
        type="submit"
        disabled={inStock === null || picked.tyre === undefined || fit.isPending}
      >
        {fit.isPending ? "Fitting…" : "Fit tyre"}
      </Button>

      <RefusalAlert error={fit.error} wording={FIT_WORDING} />
    </form>
  );

  return (
    <Load of={theTyresInStock()} beside quietWhileLoading>
      {form}
    </Load>
  );
}
