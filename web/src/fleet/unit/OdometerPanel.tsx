import { type FormEvent, useState } from "react";

import { refusalMessage } from "../../api/refusal";
import {
  checkOdometerReading,
  type OdometerCheck,
  recordOdometerReading,
  type Unit,
} from "../../api/units";
import { useCan } from "../../auth/actorContext";
import { formatCount } from "../../format/numbers";
import { useTenantDate, useTenantToday } from "../../time/tenantTime";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { Field } from "../../ui/Field";
import { TextInput } from "../../ui/TextInput";
import { useUnitLabels } from "../../units/units";
import { useFormMutation } from "../useFormMutation";
import { odometerRefusal, readOdometer } from "./odometer";
import { unitKey } from "./queryKeys";
import { odometerReadingText } from "./unit.view";

// TY037's sentence names the reading it clashes with, which is the whole
// value of the refusal (NFR-USE-005, ADR-0012).
const ODOMETER_WORDING = {
  speakable: ["TY037"],
  forbidden: "You do not have permission to record an odometer reading.",
  fallback:
    "The reading could not be checked or recorded. Try again, or call support if it keeps happening.",
};

interface Reading {
  readingDate: string;
  odometerKm: number;
}

// FR-IMP-015: the unit's latest odometer reading, and a fleet manager's own,
// written only after a confirm step shows the reading before the typed day
// and the km a day it implies (spec D5).
export function OdometerPanel({ unit }: { unit: Unit }) {
  const canManage = useCan("ManageAssets");
  const formatDate = useTenantDate();
  const labels = useUnitLabels();
  const today = useTenantToday();
  const [day, setDay] = useState(today);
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
  // The write clears only the reading it recorded, its day and its km
  // together: what was typed while it was in flight is the manager's next
  // reading. TanStack hands a pending write this render's onSuccess, so
  // `day` is the field as it stands.
  const record = useFormMutation({
    mutate: (reading: Reading) => recordOdometerReading(unit.id, reading).then(() => reading),
    invalidate: [unitKey(unit.id)],
    onSuccess: (reading) => {
      setChecked((c) => (c?.reading === reading ? null : c));
      setKm((typed) => {
        const now = readOdometer(typed);
        return now.ok && now.value === reading.odometerKm && day === reading.readingDate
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
    // The API's own words for these are field names and a format, and a
    // number past 2^53 reaches it already rounded (DR-009).
    const kmError = !parsed.ok
      ? odometerRefusal(labels)
      : parsed.value === undefined
        ? "Enter the odometer."
        : Number.isSafeInteger(parsed.value)
          ? null
          : "That odometer has too many digits to be a reading.";
    const dayError = day === "" ? "Enter the date of the reading." : null;
    setLocalError(kmError);
    setDateError(dayError);
    // A field's error reaches a screen reader through aria-describedby,
    // which is read when the field takes focus (Field.tsx).
    if (dayError !== null || kmError !== null) {
      const field = e.currentTarget.elements.namedItem(
        dayError !== null ? "readingDate" : "odometerKm",
      );
      if (field instanceof HTMLElement) field.focus();
    }
    if (kmError !== null || dayError !== null || !parsed.ok || parsed.value === undefined) return;
    record.reset();
    check.submit({ readingDate: day, odometerKm: parsed.value });
  }

  const error = record.error ?? check.error;
  // A check answered after the manager changed a field answers a reading
  // nobody is looking at, and a reading is written once (DR-018), so the
  // confirmation shows only while it matches the fields.
  const current = readOdometer(km);
  const confirm =
    checked !== null &&
    checked.reading.readingDate === day &&
    current.ok &&
    current.value === checked.reading.odometerKm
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
                setDay(e.target.value);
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

      {/* Mounted before it has content: a live region is announced when
          its content changes, not when it arrives with it. */}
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

      {/* Mounted empty for the same reason, and hidden until then so it
          takes no room in the card. */}
      <p role="status" className={record.isSuccess ? undefined : "tr-vh"}>
        {record.isSuccess ? "The reading was recorded." : null}
      </p>
      {error !== null && <p role="alert">{refusalMessage(error, ODOMETER_WORDING)}</p>}
    </Card>
  );
}
