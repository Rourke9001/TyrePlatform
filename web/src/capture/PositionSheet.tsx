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
import {
  governingTread,
  allFieldsEntered,
  positionWarnings,
  severityFor,
  treadsRead,
  type Warning,
} from "./warnings";
import { historyWarnings } from "./history";
import { PRESSURE_FINISH_DELAY_MS, TREAD_HOLD_MS } from "./keypadHolds";
import { entryKey } from "./keypadKey";
import { PHOTO_REASON, photoAsked, recordWarnings } from "./photoAsk";
import { photoSettings } from "./photoQueue";
import { placeWords } from "./place";
import { useCellPhotos } from "./useCellPhotos";
import { TreadGlyph } from "./TreadGlyph";
import { groupThousands } from "../format/groupThousands";
import { useUnitLabels } from "../units/units";
import "./capture.css";

type Reading = Pick<EntryState, "treads" | "pressureKpa">;

function firstUnfilledField({ treads, pressureKpa }: Reading, count: number): number {
  const emptyTread = treads.findIndex((t) => t === null);
  if (emptyTread !== -1) return emptyTread;
  return pressureKpa === null ? count : 0;
}

export function PositionSheet({
  rig,
  ctx,
  savedEntry: entryHere,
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
  savedEntry?: DraftPosition;
  onChange: (partial: DraftPosition) => void;
  onDone: (position: DraftPosition) => void;
  onClose: () => void;
  absent?: boolean;
  onAbsent?: (position: CapturePosition, absent: boolean) => void;
  inspection: string;
  onEnded: () => void;
}) {
  const count = ctx.config.treadReadingCount;
  const savedEntry = entryHere?.tyreId === rig.position.tyreId ? entryHere : undefined;
  const [tyreChanged] = useState(entryHere !== undefined && savedEntry === undefined);
  const [state, setState] = useState<EntryState>(() => {
    if (!savedEntry) return newEntryState(count);
    return {
      treads: [...savedEntry.treads],
      pressureKpa: savedEntry.pressureKpa,
      field: firstUnfilledField(savedEntry, count),
      buffer: "",
      advancedFrom: null,
      touched: false,
    };
  });
  const [acknowledged, setAcknowledged] = useState(false);
  const [damageType, setDamageType] = useState<string | null>(savedEntry?.damageType ?? null);
  const [note, setNote] = useState<string>(savedEntry?.note ?? "");
  const [tyreDiffers, setTyreDiffers] = useState(savedEntry?.tyreDiffers ?? false);
  const [damageOpen, setDamageOpen] = useState(false);
  const [stepShown, setStepShown] = useState(false);
  const recordedRef = useRef<RecordedWarning[]>(savedEntry?.warnings ?? []);
  const answeredRef = useRef<Reading>({
    treads: savedEntry ? [...savedEntry.treads] : Array<number | null>(count).fill(null),
    pressureKpa: savedEntry?.pressureKpa ?? null,
  });
  const [emptyBoxPrompt, setEmptyBoxPrompt] = useState<{
    index: number;
    replayCount: number;
  } | null>(null);
  const [openedAt] = useState(() => Date.now());
  const earlierVisitSeconds = useRef(savedEntry?.seconds ?? 0);

  const labels = useUnitLabels();
  const opts = { treadReadingCount: count, granularityMm: ctx.config.treadGranularityMm };
  const settings = useMemo(() => photoSettings(ctx.config), [ctx.config]);

  function findingsOf({ treads, pressureKpa }: Reading): { warnings: Warning[]; asked: boolean } {
    const entry = { treads, pressureKpa };
    const warnings = [
      ...positionWarnings(entry, rig.position, ctx.config, labels),
      ...historyWarnings(entry, rig.position, ctx, new Date(openedAt)),
    ];
    const asked = photoAsked(settings?.requirement ?? null, warnings, treadsRead(treads));
    return { warnings, asked };
  }

  const { warnings, asked } = findingsOf(state);
  const complete = allFieldsEntered(state, count);
  const needsAcknowledging = complete && warnings.length > 0 && !acknowledged;
  const damageTypes = ctx.config.damageTypes ?? [];
  const cell = useCellPhotos(inspection, rig.position, settings, onEnded);
  const noPhotos = cell.photos.length === 0;
  const oldTyresPhotos = cell.photos.some((p) => p.state === "oldTyre");
  const thisTyresPhotos = cell.photos.some((p) => p.state !== "oldTyre");
  const changedLine = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (noPhotos || oldTyresPhotos) changedLine.current?.scrollIntoView({ block: "nearest" });
  }, [noPhotos, oldTyresPhotos]);
  const photoDue = complete && asked;
  const photoStatus = cell.adding ? "Keeping the photo…" : cell.refusal;
  const saysNoRoom = !cell.adding && cell.storageLow && cell.photos.length === 0;

  function edited(from: EntryState): boolean {
    const was = answeredRef.current;
    return (
      from.pressureKpa !== was.pressureKpa ||
      from.treads.length !== was.treads.length ||
      from.treads.some((t, i) => t !== was.treads[i])
    );
  }

  function recordedFor(from: EntryState): RecordedWarning[] {
    if (!edited(from)) return recordedRef.current;
    const found = findingsOf(from);
    return recordWarnings(found.warnings, found.asked, false);
  }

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
      damageType: marks.damageType,
      tyreDiffers: marks.tyreDiffers,
      note: marks.damageType !== null && marks.note !== "" ? marks.note : null,
      seconds: earlierVisitSeconds.current + Math.round((Date.now() - openedAt) / 1000),
      warnings: recorded,
    };
  }

  function press(key: EntryKey) {
    picking.current = false;
    const result = applyKey(state, key, opts);
    setState(result.state);
    const moves = key.type === "focus" || key.type === "next";
    if (!moves && result.state !== state) onChange(snapshot(result.state));
    setEmptyBoxPrompt(
      result.stayed
        ? { index: state.field, replayCount: (emptyBoxPrompt?.replayCount ?? 0) + 1 }
        : null,
    );
    if (result.settled) scheduleAdvance(result.state);
  }

  const timer = useRef<number | undefined>(undefined);
  const picking = useRef(false);
  const camera = useRef<HTMLInputElement>(null);
  function cameraOpening() {
    picking.current = true;
  }
  function takePhoto() {
    cameraOpening();
    camera.current?.click();
  }

  const onHold = useRef<((atField: number, expected: number | null) => void) | undefined>(
    undefined,
  );

  function scheduleAdvance(from: EntryState) {
    window.clearTimeout(timer.current);
    const atField = from.field;
    const expected = atField >= count ? from.pressureKpa : from.treads[atField];
    timer.current = window.setTimeout(
      () => onHold.current?.(atField, expected),
      atField >= count ? PRESSURE_FINISH_DELAY_MS : TREAD_HOLD_MS,
    );
  }
  useEffect(() => () => window.clearTimeout(timer.current), []);

  function close() {
    if (stepShown) {
      onChange(snapshot(state, recordWarnings(warnings, asked, true)));
    } else if (edited(state)) {
      onChange(snapshot(state));
    }
    onClose();
  }

  function answer(recorded: RecordedWarning[]) {
    recordedRef.current = recorded;
    answeredRef.current = { treads: [...state.treads], pressureKpa: state.pressureKpa };
  }

  function finish() {
    if (!complete) return;
    if (needsAcknowledging) setAcknowledged(true);
    const recorded = recordWarnings(warnings, asked, true);
    answer(recorded);
    onDone(snapshot(state, recorded));
  }

  function showStep(answered: boolean) {
    window.clearTimeout(timer.current);
    if (answered) setAcknowledged(true);
    answer(recordWarnings(warnings, true, answered));
    onChange(snapshot(state));
    setStepShown(true);
  }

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
      const now = atField >= count ? state.pressureKpa : state.treads[atField];
      if (now !== expected) return;
      if (atField < count) {
        setState(applyKey(state, { type: "next" }, opts).state);
        return;
      }
      const driverStillBusy = damageOpen || picking.current || cell.adding;
      if (!complete || warnings.length > 0 || driverStillBusy) return;
      if (photoDue) {
        showStep(false);
        return;
      }
      finish();
    };
  });

  const governing = governingTread(state.treads);
  const severity = severityFor(warnings, treadsRead(state.treads));
  const place = placeWords(rig);
  const subject = rig.position.isSpare
    ? `the spare of ${rig.unit.fleetNumber}`
    : `${rig.unit.fleetNumber} position ${rig.rigNumber}`;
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
      modal={false}
      className="cap-sheet"
      ariaLabel={
        rig.position.isSpare ? `Spare, ${rig.unit.fleetNumber}` : `Position ${rig.rigNumber}`
      }
      title={rig.position.isSpare ? "Spare tyre" : `Position ${rig.rigNumber}`}
      titleAs="p"
      description={
        <>
          {rig.unit.fleetNumber} · {rig.position.axleClass.toLowerCase()}
          {place ? ` · ${place}` : ""}
          {rig.position.tyreCode ? ` · ${rig.position.tyreCode}` : ""}
        </>
      }
      onClose={close}
      afterClose={
        rig.position.isSpare && onAbsent ? (
          <Button
            variant="secondary"
            size="glove"
            className="cap-sheet-spare"
            disabled={!absent && cell.adding}
            onClick={() => {
              setEmptyBoxPrompt(null);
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
            {thisTyresPhotos || cell.adding ? "Next tyre" : "Next tyre, photo later"}
          </Button>
        ) : (
          <Keypad
            onKey={(key) => {
              const k = entryKey(key);
              if (k.type === "next" && photoDue) showStep(true);
              else if (k.type === "next" && complete) finish();
              else press(k);
            }}
            altKey={ctx.config.treadGranularityMm === 0.5 ? "half" : "delete"}
            goLabel={
              photoDue
                ? "Next: photo ›"
                : needsAcknowledging
                  ? "Seen it ›"
                  : complete
                    ? "Done ›"
                    : "Next ›"
            }
            goTone={needsAcknowledging || (photoDue && warnings.length > 0) ? "warn" : "primary"}
            goDisabled={complete && !photoDue && cell.adding}
          />
        )
      }
    >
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
          <p className="cap-hint">Enter left to right, as seen from above.</p>
        </div>
      )}

      {(tyreChanged || oldTyresPhotos) && (
        <p ref={changedLine} role="alert" className="cap-alert cap-alert--caution cap-tyre-changed">
          {!tyreChanged
            ? "The tyre here has changed. Remove the old tyre's photos below."
            : oldTyresPhotos
              ? "The tyre here has changed since you read it. Remove the old tyre's photos below, then read it again."
              : "The tyre here has changed since you read it. Read it again."}
        </p>
      )}

      <TreadReadings
        readings={state.treads.map((t) => (t === null ? "" : String(t)))}
        activeIndex={state.field < count ? state.field : undefined}
        needsReading={emptyBoxPrompt ?? undefined}
        onSelect={(i) => {
          setStepShown(false);
          press({ type: "focus", field: i });
        }}
        unitText="mm"
        pressure={{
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
      <p role="status" className={photoStatus || saysNoRoom ? "cap-hint" : "tr-vh"}>
        {photoStatus}
        {saysNoRoom && <span className="tr-vh">Not enough space for photos</span>}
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
          onBeforeCameraOpen={cameraOpening}
        />
      )}
      {damagePanel}
    </Sheet>
  );
}
