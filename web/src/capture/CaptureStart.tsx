import { useState } from "react";

import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { Keypad } from "../ui/Keypad";
import type { CaptureContext } from "./captureContext";
import { odometerRejection, odometerWarnings, projectedOdometerKm } from "./history";
import type { RecordedWarning } from "./draft";
import { entryKey } from "./keypadKey";
import { groupThousands } from "../format/groupThousands";
import { formatTreadAge } from "../format/treadAge";
import { useUnitLabels } from "../units/units";
import "./capture.css";

const ODOMETER_MAX_DIGITS = 7;

const UNIT_WORD: Record<string, string> = {
  HORSE: "Horse",
  TRAILER: "Trailer",
  RIGID: "Rigid",
  LIGHT: "Light vehicle",
};
const unitWord = (kind: string) => UNIT_WORD[kind] ?? kind;

export function CaptureStart({
  motive,
  storageBlocked,
  startBlockedFor,
  attachedIds,
  onToggleAttached,
  onStart,
}: {
  motive: CaptureContext;
  storageBlocked: boolean;
  startBlockedFor: string | null;
  attachedIds: string[];
  onToggleAttached: (vehicleId: string) => void;
  onStart: (init: {
    odometerKm: number | null;
    observedMemberVehicleIds: string[];
    warnings: RecordedWarning[];
  }) => void;
}) {
  const [typed, setTyped] = useState("");
  const [accepted, setAccepted] = useState(false);
  const [plausible, setPlausible] = useState(false);
  const labels = useUnitLabels();

  const projected = projectedOdometerKm(motive);
  const value = typed !== "" ? parseInt(typed, 10) : accepted ? projected : null;
  const rejection = odometerRejection(value, motive, labels);
  const warnings = odometerWarnings(value, motive, labels);
  const shown = typed !== "" ? typed : projected !== null ? String(projected) : "";
  const wantsOdometer = motive.unitKind !== "TRAILER";
  const held = warnings.length > 0 && !plausible;

  function start() {
    if (startBlockedFor !== null) return;
    if (rejection) return;
    if (held) return;
    onStart({
      odometerKm: wantsOdometer ? value : null,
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
        <p className="cap-eyebrow">{unitWord(motive.unitKind)}</p>
        <h1 id="start-heading" className="cap-screen-title">
          {motive.fleetNumber}
        </h1>
        <p className="cap-screen-sub">{motive.positions.length} positions on this unit</p>
      </header>

      {motive.combination && (
        <fieldset className="cap-card">
          <legend className="cap-card-title">Your rig</legend>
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
        </fieldset>
      )}

      {wantsOdometer && (
        <fieldset className="cap-card">
          <legend className="cap-card-title">Odometer</legend>
          <p className={`cap-odo${value === null ? " is-empty" : ""}`} aria-live="polite">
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
          {value === null && projected !== null && (
            <Button variant="secondary" size="glove" block onClick={() => setAccepted(true)}>
              Confirm {groupThousands(String(projected))} {labels.distance}
            </Button>
          )}
          {value === null && projected !== null && (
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
                setAccepted(false);
                setPlausible(false);
                setTyped((o) => (o.length >= ODOMETER_MAX_DIGITS ? o : o + k.digit));
              }
              if (k.type === "delete") {
                setAccepted(false);
                setPlausible(false);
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
              checked={plausible}
              onChange={(e) => setPlausible(e.target.checked)}
              label={
                <>
                  <span className="cap-confirm-msg">{w.message}</span>
                  <span className="cap-hint">Tick to confirm the reading is right.</span>
                </>
              }
            />
          ))}
        </fieldset>
      )}

      <p className="cap-notice">
        While you are working, this inspection is saved on your phone, along with a random code that
        identifies the phone to the platform, not you. Nothing else about the fleet is stored here.
      </p>

      {startBlockedFor !== null ? (
        <p role="status" className="cap-alert cap-alert--caution">
          This inspection is for {startBlockedFor}. Tick it to inspect it, or tell your fleet office
          it is not attached.
        </p>
      ) : (
        <Button
          variant="primary"
          size="glove"
          block
          onClick={start}
          disabled={storageBlocked || rejection !== null || held}
        >
          Start inspection
        </Button>
      )}
    </section>
  );
}
