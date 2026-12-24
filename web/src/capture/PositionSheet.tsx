import { useEffect, useMemo, useRef, useState } from "react";

import { Button } from "../ui/Button";
import { DamageNote } from "../ui/DamageNote";
import { CameraIcon } from "../ui/icons/Camera";
import { NoteIcon } from "../ui/icons/Note";
import { Keypad } from "../ui/Keypad";
import { PhotoCapture, PhotoInput } from "../ui/PhotoCapture";
import { Sheet } from "../ui/Sheet";
import { TreadReadings } from "../ui/TreadReadings";
import type { CaptureContext, CapturePosition } from "./captureContext";
import type { RigPosition } from "./rig";
import type { DraftPosition, RecordedWarning } from "./draft";
import type { EntryKey, EntryState } from "./entry";
import { applyKey, newEntryState } from "./entry";
import { governingTread, isComplete, positionWarnings, severityFor, treadsRead } from "./warnings";
import { historyWarnings } from "./history";
import { entryKey } from "./keypadKey";
import { PHOTO_REASON, photoAsked, recordWarnings } from "./photoAsk";
import { photoSettings } from "./photoQueue";
import { placeWords } from "./place";
import { useCellPhotos } from "./useCellPhotos";
import { TreadGlyph } from "./TreadGlyph";
import { groupThousands } from "../format/groupThousands";
import { useUnitLabels } from "../units/units";
import "./capture.css";

// The beat between the last digit that could change a field and the sheet
// acting on it, both the prototype's own numbers; longer off the pressure
// field since that hold ENDS the position.
const HOLD_MS = 200;
const PRESSURE_HOLD_MS = 450;

type Reading = Pick<EntryState, "treads" | "pressureKpa">;

export function PositionSheet({
  rig,
  ctx,
  initial,
  onChange,
  onDone,
  onClose,
  absent,
  onAbsent,
  inspection,
  onEnded,
}: {
  rig: RigPosition;
  ctx: CaptureContext;
  // FR-OFF-006: reopening a captured position shows what was entered, not an
  // empty form. The draft is the source of truth and this is how it gets back
  // onto the screen.
  initial?: DraftPosition;
  // FR-OFF-005: "every entry … written incrementally". Fired per keystroke,
  // not per completed position. The flat-battery case is mid-position.
  onChange: (partial: DraftPosition) => void;
  onDone: (position: DraftPosition) => void;
  onClose: () => void;
  // TYRE-155 / FR-INS-066: whether this spare is already marked absent, and
  // the toggle that marks or unmarks it. Both optional and both meaningless
  // off a spare sheet. A running position with no tyre is a fitment fact for
  // the register, never this.
  absent?: boolean;
  onAbsent?: (position: CapturePosition, absent: boolean) => void;
  // The inspection this sheet's photographs belong to, and what to do when the
  // phone holds another one, or none (TYRE-543).
  inspection: string;
  onEnded: () => void;
}) {
  const count = ctx.config.treadReadingCount;
  const [state, setState] = useState<EntryState>(() => {
    if (!initial) return newEntryState(count);
    // TYRE-148: the field a driver comes back to is the first one they have
    // not filled, NFR-USE-011's interrupted position, and on a position
    // with nothing left to fill, the first, so a reopen-to-look is unchanged.
    const firstEmpty = initial.treads.findIndex((t) => t === null);
    const field = firstEmpty !== -1 ? firstEmpty : initial.pressureKpa === null ? count : 0;
    return {
      treads: [...initial.treads],
      pressureKpa: initial.pressureKpa,
      field,
      buffer: "",
      advancedFrom: null,
      touched: false,
    };
  });
  const [acknowledged, setAcknowledged] = useState(false);
  // FR-OFF-005, FR-OFF-006: saved as changed, shown again on reopening.
  const [damageType, setDamageType] = useState<string | null>(initial?.damageType ?? null);
  const [note, setNote] = useState<string>(initial?.note ?? "");
  const [tyreDiffers, setTyreDiffers] = useState(initial?.tyreDiffers ?? false);
  const [damageOpen, setDamageOpen] = useState(false);
  const [stepShown, setStepShown] = useState(false);
  // The latest recorded responses and the readings they answer, taken from
  // the entry as the sheet opened: `initial` is the live draft entry, which
  // every keystroke save rewrites (spec D4, The record).
  const recordedRef = useRef<RecordedWarning[]>(initial?.warnings ?? []);
  const answeredRef = useRef<Reading>({
    treads: initial ? [...initial.treads] : Array<number | null>(count).fill(null),
    pressureKpa: initial?.pressureKpa ?? null,
  });
  // The box a Next stayed on. It holds until the next key or tap, with no
  // timer deciding when it goes (TYRE-491, U178); beat grows with each stay
  // so the shake and the words replay.
  const [needs, setNeeds] = useState<{ index: number; beat: number } | null>(null);
  // NFR-OBS-007. Wall clock from when the sheet opened, plus anything a
  // previous visit already cost. A driver who backs out and returns is
  // measured for both, which is the honest reading of "time per position".
  const [openedAt] = useState(() => Date.now());
  const carried = useRef(initial?.seconds ?? 0);

  const labels = useUnitLabels();
  const opts = { treadReadingCount: count, granularityMm: ctx.config.treadGranularityMm };
  const entry = { treads: state.treads, pressureKpa: state.pressureKpa };
  const warnings = useMemo(
    () => [
      ...positionWarnings(entry, rig.position, ctx.config, labels),
      // Frozen at open, like CaptureFlow/CaptureReview:
      // FR-INS-035's rate has elapsed time as its denominator, and a
      // render-time read would drift from the diagram's.
      ...historyWarnings(entry, rig.position, ctx, new Date(openedAt)),
    ],
    // entry is rebuilt from state every render, so depending on state (not
    // the fresh entry object) is what actually makes this a memo rather than
    // a recompute-on-every-render in disguise.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state, rig.position, ctx, labels],
  );
  const complete = isComplete(entry, count);
  const held = complete && warnings.length > 0 && !acknowledged;
  const settings = useMemo(() => photoSettings(ctx.config), [ctx.config]);
  const damageTypes = ctx.config.damageTypes ?? [];
  const cell = useCellPhotos(
    inspection,
    rig.position.vehicleId,
    rig.position.id,
    settings,
    onEnded,
  );
  // FR-INS-039 as revised by E-61 (U287 items 3 and 4(d)): the tenant's
  // setting and this tyre's standing warnings decide the photo step.
  const asked = photoAsked(settings?.requirement ?? null, warnings, treadsRead(state.treads));
  const photoDue = complete && asked;

  // Object identity is not enough: applyKey returns a fresh state for a
  // focus tap too, so tapping to read looks like an edit, and treating it
  // as one let a look-and-leave visit overwrite a previous visit's
  // FR-INS-040 responses.
  function edited(from: EntryState): boolean {
    const was = answeredRef.current;
    return (
      from.pressureKpa !== was.pressureKpa ||
      from.treads.length !== was.treads.length ||
      from.treads.some((t, i) => t !== was.treads[i])
    );
  }

  // FR-INS-040 with FR-INS-039 (spec D4, The record): the answers recorded
  // for these readings, else this render's warnings and ask, unanswered, so
  // every save carries the warnings of what it saves. A position sent
  // without the close that would have written them still carries them.
  function recordedFor(from: EntryState): RecordedWarning[] {
    return edited(from) ? recordWarnings(warnings, asked, false) : recordedRef.current;
  }

  // Carries the previous visit's FR-INS-040 records forward: the
  // incremental save wholesale-replaces the draft position on every
  // keystroke, so an empty default would turn an ACKNOWLEDGED/CONFIRMED
  // warning into no record at all, a corruption that then submits into
  // append-only history.
  function snapshot(
    from: EntryState,
    recorded: RecordedWarning[] = recordedFor(from),
    marks: { damageType: string | null; note: string; tyreDiffers: boolean } = {
      damageType,
      note,
      tyreDiffers,
    },
  ): DraftPosition {
    return {
      positionId: rig.position.id,
      vehicleId: rig.position.vehicleId,
      tyreId: rig.position.tyreId,
      treads: from.treads,
      pressureKpa: from.pressureKpa,
      pressureTemperature: "UNKNOWN",
      // FR-INS-024 as revised by E-57: damage is a chosen type, and the
      // note belongs to it (spec D3).
      damageFlag: marks.damageType !== null,
      damageType: marks.damageType,
      tyreDiffers: marks.tyreDiffers,
      note: marks.damageType !== null && marks.note !== "" ? marks.note : null,
      seconds: carried.current + Math.round((Date.now() - openedAt) / 1000),
      warnings: recorded,
    };
  }

  // FR-OFF-005 verbatim: written as typed. Runs after commit, not inline in
  // press(), since press() is called from a render loop and render must
  // stay pure. Guarded by object identity, not an invocation count, against
  // StrictMode's double-fire.
  const initialState = useRef(state);
  useEffect(() => {
    if (state === initialState.current) return;
    onChange(snapshot(state));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- state carries treads/pressureKpa, rig/carried/openedAt are stable for the sheet's lifetime, and onChange is a prop deliberately excluded: the effect must fire on a state change, not on a parent re-render handing it a new closure.
  }, [state]);

  function press(key: EntryKey) {
    picking.current = false;
    const result = applyKey(state, key, opts);
    setState(result.state);
    setNeeds(result.stayed ? { index: state.field, beat: (needs?.beat ?? 0) + 1 } : null);
    if (result.settled) scheduleAdvance(result.state);
  }

  // React 19 removed the argument-less useRef overload.
  const timer = useRef<number | undefined>(undefined);
  // A camera opened since the last key, from Photo or from the strip: it is
  // open over the sheet, and a hold that closed the sheet would detach the
  // input the photograph comes back to (TYRE-448). The next key clears it.
  const picking = useRef(false);
  const camera = useRef<HTMLInputElement>(null);
  function cameraOpening() {
    picking.current = true;
  }
  function takePhoto() {
    cameraOpening();
    camera.current?.click();
  }

  // Refreshed on every commit: the callback outlives the render that armed
  // it, so it must run this render's closure. Deliberately not a state
  // updater, since onDone would then fire twice under StrictMode and
  // record the position twice.
  const onHold = useRef<((atField: number, expected: number | null) => void) | undefined>(
    undefined,
  );

  function scheduleAdvance(from: EntryState) {
    window.clearTimeout(timer.current);
    const atField = from.field;
    const expected = atField >= count ? from.pressureKpa : from.treads[atField];
    timer.current = window.setTimeout(
      () => onHold.current?.(atField, expected),
      atField >= count ? PRESSURE_HOLD_MS : HOLD_MS,
    );
  }
  useEffect(() => () => window.clearTimeout(timer.current), []);

  // FR-INS-040: walking away without answering is one of the answers the
  // record must hold. finish() records ACKNOWLEDGED/CONFIRMED; this writes
  // standing warnings with a null response only when a reading actually
  // moved, since an unchanged visit is checking, not walking away, and the
  // incremental save already stored that entry.
  // Close from the photo step answers it, as its button would.
  function close() {
    if (stepShown) {
      onChange(snapshot(state, recordWarnings(warnings, asked, true)));
    } else if (edited(state)) {
      onChange(snapshot(state));
    }
    onClose();
  }

  // The responses just recorded, and the readings they answer.
  function answer(recorded: RecordedWarning[]) {
    recordedRef.current = recorded;
    answeredRef.current = { treads: [...state.treads], pressureKpa: state.pressureKpa };
  }

  function finish() {
    if (!complete) return;
    // FR-INS-040: the warning was displayed and the driver acted on it. One
    // tap does both. The alert has been on screen since the position
    // completed, so "Seen it" records the response and moves on, exactly as
    // the prototype's advance() does.
    if (held) setAcknowledged(true);
    const recorded = recordWarnings(warnings, asked, true);
    answer(recorded);
    onDone(snapshot(state, recorded));
  }

  // "Next: photo" answers the warnings as "Seen it" does, and the ask with
  // them (spec D4). The step a clean tyre reaches by itself under mandatory
  // records the ask unanswered until the driver acts (red team I3).
  function showStep(answered: boolean) {
    // A hold armed before the step would, firing on it, write the ask
    // unanswered over this answer (TYRE-448).
    window.clearTimeout(timer.current);
    if (answered) setAcknowledged(true);
    answer(recordWarnings(warnings, true, answered));
    onChange(snapshot(state));
    setStepShown(true);
  }

  // Every damage or flag change is saved as it is made (FR-OFF-005).
  function mark(next: Partial<{ damageType: string | null; note: string; tyreDiffers: boolean }>) {
    const marks = { damageType, note, tyreDiffers, ...next };
    setDamageType(marks.damageType);
    setNote(marks.note);
    setTyreDiffers(marks.tyreDiffers);
    onChange(snapshot(state, recordedFor(state), marks));
  }

  useEffect(() => {
    onHold.current = (atField, expected) => {
      if (stepShown || state.field !== atField) return;
      // The prototype's holdThenAdvance guard, and the reason a fourth
      // pressure digit or a correction typed inside the beat is never
      // swallowed: if the value moved, the driver is still working.
      const now = atField >= count ? state.pressureKpa : state.treads[atField];
      if (now !== expected) return;
      if (atField < count) {
        setState(applyKey(state, { type: "next" }, opts).state);
        return;
      }
      // Off the pressure field the hold ends the position, the one place
      // FR-INS-040 could be defeated by a self-closing sheet; a clean
      // position closes itself instead, saving a tap against NFR-USE-001a.
      // The !complete half is wider than the prototype's deliberately:
      // finish() no-ops when incomplete, so it costs no taps. An open damage
      // panel, the camera or a photograph being kept is the driver still
      // working, so Done closes it.
      if (!complete || warnings.length > 0 || damageOpen || picking.current || cell.adding) {
        return;
      }
      if (photoDue) {
        showStep(false);
        return;
      }
      finish();
    };
  });

  const governing = governingTread(state.treads);
  // Banded on the treads, like the diagram cell this sheet zooms in on: a
  // below-removal reading has to look urgent the moment it is legible, not
  // once a pressure the driver may never take has been typed.
  const severity = severityFor(warnings, treadsRead(state.treads));
  const place = placeWords(rig);
  const subject =
    rig.displayNumber === null
      ? `the spare of ${rig.context.fleetNumber}`
      : `${rig.context.fleetNumber} position ${rig.displayNumber}`;
  const damagePanel =
    damageTypes.length > 0 && (damageOpen || stepShown) ? (
      <DamageNote
        className="cap-damage"
        types={damageTypes.map((t) => ({ value: t, label: t }))}
        type={damageType}
        onTypeChange={(t) =>
          t === null ? mark({ damageType: null, note: "" }) : mark({ damageType: t })
        }
        note={note}
        onNoteChange={(v) => mark({ note: v })}
      />
    ) : null;

  return (
    <Sheet
      open
      // U145: docked, not modal (ui/Sheet.tsx).
      modal={false}
      className="cap-sheet"
      // Named the way the diagram cell that opens it is named. A spare
      // carries no walk-around number, so naming it for its unit is the
      // only thing that tells them apart: every configuration has a spare
      // count, so a rig has one per unit (BR-VEH-003).
      ariaLabel={
        rig.displayNumber === null
          ? `Spare, ${rig.context.fleetNumber}`
          : `Position ${rig.displayNumber}`
      }
      title={rig.displayNumber === null ? "Spare tyre" : `Position ${rig.displayNumber}`}
      titleAs="p"
      // FR-INS-026: the tyre identified from fitment state, shown for
      // confirmation; the toggle below it is FR-INS-027's report.
      description={
        <>
          {rig.context.fleetNumber} · {rig.position.axleClass.toLowerCase()}
          {place ? ` · ${place}` : ""}
          {rig.position.tyreCode ? ` · ${rig.position.tyreCode}` : ""}
        </>
      }
      onClose={close}
      trailing={
        // TYRE-155 / FR-INS-066: on the spare sheet only. It stands in for
        // the Close a driver with no spare would tap, so it adds no tap; the
        // observation rides to the server (000041).
        rig.position.isSpare && onAbsent ? (
          <Button
            variant="secondary"
            size="glove"
            className="cap-sheet-spare"
            // Marking one moves the walk on as Done does, so it waits for a
            // photograph being kept (TYRE-448). Taking the mark back stays.
            disabled={!absent && cell.adding}
            onClick={() => {
              setNeeds(null);
              onAbsent(rig.position, !absent);
            }}
          >
            {absent ? "Spare is here" : "No spare on this unit"}
          </Button>
        ) : undefined
      }
      footer={
        stepShown ? (
          <Button variant="primary" size="glove" block disabled={cell.adding} onClick={finish}>
            {cell.photos.length > 0 || cell.adding ? "Next tyre" : "Next tyre, photo later"}
          </Button>
        ) : (
          <Keypad
            // Next advances while the position is unfinished (staying on an
            // empty box, TYRE-491) and finishes it once it is complete. Wiring it
            // straight to finish() strands a 1-3mm tread: those never settle (30
            // is still under the 35mm ceiling, so another digit is possible),
            // finish() returns early on
            // an incomplete position, and the driver has no way forward, on
            // the exact reading the product exists to catch.
            onKey={(key) => {
              const k = entryKey(key);
              if (k.type === "next" && photoDue) showStep(true);
              else if (k.type === "next" && complete) finish();
              else press(k);
            }}
            // U145: the half key's slot is ui/Keypad.tsx's rule.
            altKey={ctx.config.treadGranularityMm === 0.5 ? "half" : "delete"}
            goLabel={
              photoDue ? "Next: photo ›" : held ? "Seen it ›" : complete ? "Done ›" : "Next ›"
            }
            goTone={held || (photoDue && warnings.length > 0) ? "warn" : "primary"}
            // A photograph being kept is shown on the sheet it was taken
            // from: its refusal has nowhere else to go (TYRE-448).
            goDisabled={complete && !photoDue && cell.adding}
          />
        )
      }
    >
      {/* FR-INS-027 as revised by E-59 (U287 item 4(c)): under the tyre's
          code, shown only where the register names a tyre. It changes no
          reading: the driver reads the tyre in front of them (spec, What a
          flagged reading means). */}
      {rig.position.tyreId !== null && (
        <Button
          variant="ghost"
          size="glove"
          className="cap-differs"
          aria-pressed={tyreDiffers}
          onClick={() => mark({ tyreDiffers: !tyreDiffers })}
        >
          Not the tyre I expected
        </Button>
      )}

      {rig.position.side !== null && (
        <div className="cap-frame">
          <TreadGlyph side={rig.position.side} count={count} />
          {/* The one training sentence decision D-A promised (BR-VEH-001:
              "one diagram, one training message"). No inner/outer. */}
          <p className="cap-hint">Enter left to right, as seen from above.</p>
        </div>
      )}

      <TreadReadings
        readings={state.treads.map((t) => (t === null ? "" : String(t)))}
        governingIndex={null}
        activeIndex={state.field < count ? state.field : undefined}
        needsReading={needs ?? undefined}
        onSelect={(i) => {
          // A reading tapped from the photo step goes back to it.
          setStepShown(false);
          press({ type: "focus", field: i });
        }}
        unitText="mm"
        pressure={{
          // U55 with owner ruling B8 (TYRE-342): grouped as typed, as the
          // odometer readout is.
          value: state.pressureKpa === null ? "" : groupThousands(String(state.pressureKpa)),
          caption: "Press.",
          unitText: labels.pressure,
          ariaLabel: "Pressure",
          active: state.field === count,
          onSelect: () => {
            setStepShown(false);
            press({ type: "focus", field: count });
          },
        }}
      />

      <div className="cap-alerts">
        {warnings.map((w) => (
          <p key={w.code} role="alert" className={`cap-alert cap-alert--${severity}`}>
            {w.message}
          </p>
        ))}
        {complete && warnings.length === 0 && (
          <p className="cap-alert cap-alert--ok">Nothing to flag ({governing}mm).</p>
        )}
      </div>

      {/* FR-INS-023: a Photo on every tyre while the tenant's limit allows,
          and Damage where the tenant lists types. Neither moves the keypad's
          field (NFR-USE-004). */}
      {!stepShown && (
        <div className="cap-tools">
          {settings !== null && cell.room > 0 && (
            <>
              <PhotoInput inputRef={camera} room={cell.room} onAdd={cell.add} />
              <Button variant="ghost" size="glove" icon={CameraIcon} onClick={takePhoto}>
                Photo
              </Button>
            </>
          )}
          {damageTypes.length > 0 && (
            <Button
              variant="ghost"
              size="glove"
              icon={NoteIcon}
              aria-expanded={damageOpen}
              onClick={() => setDamageOpen((o) => !o)}
            >
              {damageType === null ? "Damage" : `Damage: ${damageType}`}
            </Button>
          )}
        </div>
      )}
      {/* Rendered empty, since a live region added with its words is often
          not read out. While a photograph is kept it says why the ways on
          are greyed. It also speaks the short-of-space notice of a tyre
          with no photograph, which PhotoCapture shows but mounts with its
          words; the strip's own line speaks it once one is held (TYRE-448). */}
      <p role="status" className="cap-hint cap-tools-status">
        {cell.adding ? "Keeping the photo…" : cell.refusal}
        {!cell.adding && cell.storageLow && cell.photos.length === 0 ? (
          <span className="tr-vh">Not enough space for photos</span>
        ) : null}
      </p>

      {(stepShown || cell.photos.length > 0 || cell.storageLow) && (
        <PhotoCapture
          photos={cell.photos}
          onAdd={cell.add}
          onRemove={cell.remove}
          required={stepShown}
          reason={stepShown ? PHOTO_REASON : undefined}
          subject={subject}
          max={settings?.maxPerPosition}
          storageLow={cell.storageLow}
          onOpen={cameraOpening}
        />
      )}
      {damagePanel}
    </Sheet>
  );
}
