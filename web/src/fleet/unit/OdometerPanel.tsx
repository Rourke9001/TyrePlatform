import { type FormEvent, useState } from "react";

import { refusalMessage, type RefusalWording } from "../../api/refusal";
import {
  checkOdometerReading,
  type OdometerCheck,
  recordOdometerReading,
  type Unit,
} from "../../api/units";
import { useCan } from "../../auth/actorContext";
import { formatCount } from "../../format/numbers";
import { useTenantDate } from "../../time/tenantTime";
import { useTenantToday } from "../../time/useTenantToday";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { Field } from "../../ui/Field";
import { TextInput } from "../../ui/TextInput";
import { useUnitLabels } from "../../units/units";
import { useFormMutation } from "../useFormMutation";
import { odometerRefusal, readOdometer } from "./odometer";
import { unitKey } from "./queryKeys";
import { odometerReadingText } from "./unit.view";

const ODOMETER_WORDING: RefusalWording = {
  speakable: ["TY037"],
  forbidden: "You do not have permission to record an odometer reading.",
  fallback:
    "The reading could not be checked or recorded. Try again, or call support if it keeps happening.",
};

interface Reading {
  readingDate: string;
  odometerKm: number;
}

export function OdometerPanel({ unit }: { unit: Unit }) {
  const canManage = useCan("ManageAssets");
  const formatDate = useTenantDate();
  const labels = useUnitLabels();
  const today = useTenantToday();
  const [chosenDay, setChosenDay] = useState<string | null>(null);
  const day = chosenDay ?? today;
  const [km, setKm] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const [dateError, setDateError] = useState<string | null>(null);
  const [checked, setChecked] = useState<{ reading: Reading; answer: OdometerCheck } | null>(null);

  const check = useFormMutation({
    mutate: (reading: Reading) =>
      checkOdometerReading(unit.id, reading).then((answer) => ({ reading, answer })),
    invalidate: [],
    onSuccess: (result) => {
      setChecked(result);
    },
  });
  const record = useFormMutation({
    mutate: (reading: Reading) => recordOdometerReading(unit.id, reading).then(() => reading),
    invalidate: [unitKey(unit.id)],
    onSuccess: (reading) => {
      setChecked((c) => (c?.reading === reading ? null : c));
      setKm((typed) => {
        const now = readOdometer(typed);
        return now.kind === "km" && now.km === reading.odometerKm && day === reading.readingDate
          ? ""
          : typed;
      });
    },
  });

  if (!unit.hasOdometer) return null;

  function edited() {
    setChecked(null);
    setLocalError(null);
    setDateError(null);
    check.reset();
    record.reset();
  }

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const parsed = readOdometer(km);
    const kmError =
      parsed.kind === "invalid"
        ? odometerRefusal(labels)
        : parsed.kind === "blank"
          ? "Enter the odometer."
          : Number.isSafeInteger(parsed.km)
            ? null
            : "That odometer has too many digits to be a reading.";
    const dayError = day === "" ? "Enter the date of the reading." : null;
    setLocalError(kmError);
    setDateError(dayError);
    if (dayError !== null || kmError !== null) {
      const field = e.currentTarget.elements.namedItem(
        dayError !== null ? "readingDate" : "odometerKm",
      );
      if (field instanceof HTMLElement) field.focus();
    }
    if (kmError !== null || dayError !== null || parsed.kind !== "km") return;
    record.reset();
    check.submit({ readingDate: day, odometerKm: parsed.km });
  }

  const error = record.error ?? check.error;
  const current = readOdometer(km);
  const confirm =
    checked !== null &&
    checked.reading.readingDate === day &&
    current.kind === "km" &&
    current.km === checked.reading.odometerKm
      ? checked
      : null;

  return (
    <Card title="Odometer" padding="md">
      <p className="unit-odometer-latest">
        {unit.latestOdometer === null
          ? "No reading yet"
          : odometerReadingText(unit.latestOdometer, formatDate, labels.distance)}
      </p>

      {canManage && (
        <form className="unit-form unit-form--row" onSubmit={submit} noValidate>
          <Field label="Date" error={dateError ?? undefined}>
            <TextInput
              id={`unit-odometer-day-${unit.id}`}
              name="readingDate"
              type="date"
              value={day}
              max={today}
              onChange={(e) => {
                setChosenDay(e.target.value);
                edited();
              }}
              required
            />
          </Field>
          <Field label="Odometer" error={localError ?? undefined}>
            <TextInput
              id={`unit-odometer-km-${unit.id}`}
              name="odometerKm"
              inputMode="numeric"
              autoComplete="off"
              mono
              suffix={labels.distance}
              value={km}
              onChange={(e) => {
                setKm(e.target.value);
                edited();
              }}
            />
          </Field>
          <Button type="submit" disabled={check.isPending}>
            {check.isPending ? "Checking…" : "Check"}
          </Button>
        </form>
      )}

      <div aria-live="polite">
        {confirm !== null && (
          <div className="unit-odometer-confirm">
            <p>
              {confirm.answer.previous === null
                ? "No earlier reading."
                : `Previous reading: ${odometerReadingText(confirm.answer.previous, formatDate, labels.distance)}.`}
            </p>
            {confirm.answer.kmPerDay !== null && (
              <p>{`That is ${formatCount(confirm.answer.kmPerDay)} ${labels.distance} a day since then.`}</p>
            )}
            <div className="unit-odometer-actions">
              <Button
                variant="primary"
                disabled={record.isPending}
                onClick={() => {
                  record.submit(confirm.reading);
                }}
              >
                {record.isPending ? "Recording…" : "Record this reading"}
              </Button>
              <Button onClick={edited}>Change</Button>
            </div>
          </div>
        )}
      </div>

      <p role="status" className={record.isSuccess ? undefined : "tr-vh"}>
        {record.isSuccess ? "The reading was recorded." : null}
      </p>
      {error !== null && <p role="alert">{refusalMessage(error, ODOMETER_WORDING)}</p>}
    </Card>
  );
}
