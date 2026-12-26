import { useState, type ReactNode } from "react";

import type { UnitKind } from "../api/vehicles";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { Keypad } from "../ui/Keypad";
import type { CaptureContext } from "./captureContext";
import { odometerRejection, odometerWarnings } from "./history";
import type { RecordedWarning } from "./draft";
import { entryKey } from "./keypadKey";
import { groupThousands } from "../format/groupThousands";
import { plural } from "../format/numbers";
import { formatTreadAge } from "../format/treadAge";
import { useUnitLabels } from "../units/units";
import "./capture.css";

const ODOMETER_MAX_DIGITS = 7;

const UNIT_WORD: Record<UnitKind, string> = {
  HORSE: "Horse",
  TRAILER: "Trailer",
  RIGID: "Rigid",
  LIGHT: "Light vehicle",
};

function CardGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="cap-card">
      <fieldset className="cap-card-group">
        <legend className="cap-card-title">{title}</legend>
        {children}
      </fieldset>
    </div>
  );
}

export function CaptureStart({
  motive,
  storageBlocked,
  readingAgain,
  untickedTaskUnit,
  attachedIds,
  onToggleAttached,
  onStart,
}: {
  motive: CaptureContext;
  storageBlocked: boolean;
  readingAgain: boolean;
  untickedTaskUnit: string | null;
  attachedIds: string[];
  onToggleAttached: (vehicleId: string) => void;
  onStart: (init: {
    odometerKm: number | null;
    observedMemberVehicleIds: string[];
    warnings: RecordedWarning[];
  }) => void;
}) {
  const [typed, setTyped] = useState("");
  const [confirmedKm, setConfirmedKm] = useState<number | null>(null);
  const [confirmedWarnings, setConfirmedWarnings] = useState<string | null>(null);
  const labels = useUnitLabels();

  const projected = motive.odometerProjectedKm ?? null;
  const recordedKm =
    typed !== "" ? parseInt(typed, 10) : confirmedKm === projected ? projected : null;
  const rejection = odometerRejection(recordedKm, motive, labels);
  const warnings = odometerWarnings(recordedKm, motive, labels);
  const shown = typed !== "" ? typed : projected !== null ? String(projected) : "";
  const wantsOdometer = motive.unitKind !== "TRAILER";
  const warned = warnings.map((w) => w.message).join(" ");
  const warningsConfirmed = confirmedWarnings === warned;
  const held = warnings.length > 0 && !warningsConfirmed;

  function clearConfirmed() {
    setConfirmedKm(null);
    setConfirmedWarnings(null);
  }

  function start() {
    if (readingAgain || untickedTaskUnit !== null) return;
    if (rejection) return;
    if (held) return;
    onStart({
      odometerKm: wantsOdometer ? recordedKm : null,
      observedMemberVehicleIds: attachedIds,
      warnings: warnings.map((w) => ({
        code: w.code,
        enteredValue: w.enteredValue,
        response: "CONFIRMED" as const,
      })),
    });
  }

  return (
    <section className="cap-screen" aria-labelledby="start-heading">
      <header className="cap-screen-head">
        <p className="cap-eyebrow">{UNIT_WORD[motive.unitKind]}</p>
        <h1 id="start-heading" className="cap-screen-title">
          {motive.fleetNumber}
        </h1>
        <p className="cap-screen-sub">
          {plural(motive.positions.length, "position", "positions")} on this unit
        </p>
      </header>

      {motive.combination && (
        <CardGroup title="Your rig">
          <p className="cap-hint">Confirm what is coupled up. Untick anything that is not here.</p>
          <ul className="cap-members">
            {motive.combination.members.map((m) => (
              <li key={m.vehicleId}>
                <Checkbox
                  variant="card"
                  checked={attachedIds.includes(m.vehicleId)}
                  disabled={m.vehicleId === motive.vehicleId}
                  onChange={() => onToggleAttached(m.vehicleId)}
                  label={
                    <>
                      <span className="cap-member-id">{m.fleetNumber}</span>
                      {m.descriptor && <span className="cap-member-note">{m.descriptor}</span>}
                    </>
                  }
                />
              </li>
            ))}
          </ul>
          <p className="cap-hint">
            Something else coupled up? Finish this inspection and tell the office. They set the rig.
          </p>
        </CardGroup>
      )}

      {wantsOdometer && (
        <CardGroup title="Odometer">
          <p className={`cap-odo${recordedKm === null ? " is-empty" : ""}`} aria-live="polite">
            {groupThousands(shown === "" ? "000000" : shown)}
            <span className="cap-odo-unit">{labels.distance}</span>
          </p>
          <p className="cap-hint">
            {motive.lastOdometerKm === null
              ? "No odometer reading from an inspection yet. This one starts the count."
              : `Last reading ${groupThousands(String(motive.lastOdometerKm))} ${labels.distance}`}
            {motive.lastOdometerAgeDays != null
              ? `, ${formatTreadAge(motive.lastOdometerAgeDays)}`
              : ""}
          </p>
          {recordedKm === null && projected !== null && (
            <Button
              variant="secondary"
              size="glove"
              block
              onClick={() => setConfirmedKm(projected)}
            >
              Confirm {groupThousands(String(projected))} {labels.distance}
            </Button>
          )}
          {recordedKm === null && projected !== null && (
            <p className="cap-hint">
              Worked out from that reading and this unit&apos;s usual daily distance. Check it
              against the dash. Confirm it, type the real number, or skip it.
            </p>
          )}
          <Keypad
            altKey="delete"
            goLabel="Done ›"
            onKey={(key) => {
              const k = entryKey(key);
              if (k.type === "digit" && typed.length < ODOMETER_MAX_DIGITS) {
                clearConfirmed();
                setTyped((o) => (o.length >= ODOMETER_MAX_DIGITS ? o : o + k.digit));
              }
              if (k.type === "delete") {
                clearConfirmed();
                setTyped((t) => t.slice(0, -1));
              }
              if (k.type === "next") start();
            }}
          />
          {rejection && (
            <p role="alert" className="cap-alert cap-alert--stop">
              {rejection}
            </p>
          )}
          {warnings.map((w) => (
            <Checkbox
              key={w.code}
              variant="card"
              className="cap-confirm"
              checked={warningsConfirmed}
              onChange={(e) => setConfirmedWarnings(e.target.checked ? warned : null)}
              label={
                <>
                  <span className="cap-confirm-msg">{w.message}</span>
                  <span className="cap-hint">Tick to confirm the reading is right.</span>
                </>
              }
            />
          ))}
        </CardGroup>
      )}

      <p className="cap-notice">
        While you are working, this inspection is saved on your phone, along with a random code that
        identifies the phone to the platform, not you. Nothing else about the fleet is stored here.
      </p>

      {untickedTaskUnit !== null ? (
        <p role="status" className="cap-alert cap-alert--caution">
          This inspection is for {untickedTaskUnit}. Tick it to inspect it, or tell your fleet
          office it is not attached.
        </p>
      ) : (
        <Button
          variant="primary"
          size="glove"
          block
          onClick={start}
          loading={readingAgain}
          disabled={storageBlocked || rejection !== null || held}
        >
          Start inspection
        </Button>
      )}
    </section>
  );
}
