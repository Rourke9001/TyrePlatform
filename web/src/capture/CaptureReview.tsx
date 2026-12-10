import { useEffect, useId, useMemo, useState } from "react";

import { groupThousands, groupWhole } from "../format/groupThousands";
import { useTenantInstant } from "../time/tenantTime";
import { Button } from "../ui/Button";
import { ListRow } from "../ui/ListRow";
import { TextArea } from "../ui/TextArea";
import type { CaptureContext } from "./captureContext";
import type { Draft, RecordedWarning } from "./draft";
import { cellKey } from "./draft";
import { heldPhotoCounts } from "./photoQueue";
import { reviewRows } from "./reviewRows";
import { completenessByUnit, rigPositions } from "./rig";
import { PHOTO_ASKED, type WarningCode } from "./warnings";
import "./capture.css";

// Short driver-facing names for what was flagged; the full sentence was shown
// and acted on at the position (FR-INS-040). A Record over the closed
// WarningCode union, not a lookup with a fallback, so a new code without a
// name is a compile error (CR-010/OR-LEG-001 governs every string).
const WARNING_NAME: Record<WarningCode, string> = {
  "FR-INS-031a": "Pressure well off target",
  "FR-INS-033": "Big jump on the odometer",
  "FR-INS-034": "Deeper than last time",
  "FR-INS-035": "Wearing fast",
  "FR-INS-036": "At or below the replacement point",
  "FR-INS-037": "Pressure off target",
  "FR-INS-041": "Uneven wear across the tyre",
};

// The recorded ask (FR-INS-039) is no warning the phone raised; the review's
// own row names it (spec D5).
function raised(w: RecordedWarning): w is RecordedWarning & { code: WarningCode } {
  return w.code !== PHOTO_ASKED;
}

// NFR-USE-001's budget, frozen at review-open rather than ticking (a
// summary, not a stopwatch). Elapsed time here; the acceptance median is
// measured from per-position seconds instead (payload.ts, TYRE-150).
// A draft resumed days later (ADR-0009) reads in hours, not thousands of
// minutes (TYRE-171).
function elapsedWords(fromIso: string, to: number): string {
  const seconds = Math.max(0, Math.round((to - Date.parse(fromIso)) / 1000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (hours > 0) return `${groupThousands(String(hours))} hr ${minutes % 60} min`;
  return minutes === 0 ? `${seconds} sec` : `${minutes} min ${seconds % 60} sec`;
}

export function CaptureReview({
  contexts,
  draft,
  doneCells,
  absentCells,
  resumedStartedAt,
  onBack,
  onOpen,
  onText,
  onSubmit,
  submitting = false,
}: {
  contexts: CaptureContext[];
  draft: Draft;
  // Computed once by CaptureFlow from the same predicate the submit payload
  // filters on, so the count the driver reads and the completeness_pct the
  // server stores cannot disagree.
  doneCells: ReadonlySet<string>;
  // TYRE-155: off the denominator here too, so a unit with no spare reads
  // "all done" at the last screen before submit, not just on the walk-around.
  absentCells: ReadonlySet<string>;
  // A draft loaded from the phone, else null: only a resumed inspection says
  // when it began (TYRE-323, the owner's answer 2).
  resumedStartedAt: string | null;
  // The shortfall above is only useful if the driver can act on it while they
  // are still standing at the vehicle.
  onBack: () => void;
  // Spec D5: a row of what the app found opens that tyre.
  onOpen: (cell: string) => void;
  // Each box written to the draft as it is typed, so a way out of the
  // review and back finds it as it was.
  onText: (patch: { comment: string | null } | { defectReport: string | null }) => void;
  onSubmit: (patch: { comment: string | null; defectReport: string | null }) => void;
  // A submit is under way: the draft the boxes and a reopened tyre write to
  // is queued and then gone, so the review is final (TYRE-448).
  submitting?: boolean;
}) {
  const units = completenessByUnit(contexts, doneCells, absentCells);
  const tenantInstant = useTenantInstant();
  const [comment, setComment] = useState(draft.comment ?? "");
  const [defect, setDefect] = useState(draft.defectReport ?? "");
  const [openedAt] = useState(() => Date.now());
  const commentId = useId();
  const defectId = useId();

  const done = units.reduce((n, u) => n + u.done, 0);
  const total = units.reduce((n, u) => n + u.total, 0);

  // The same projection the diagram numbers from, so "Position 7" here is
  // the wheel just stood at. The fleet number rides along since a spare
  // carries no walk-around number and every unit in a rig has one
  // (BR-VEH-003), or two flagged spares would render as identical rows.
  const whereOf = useMemo(() => {
    const map = new Map<string, string>();
    for (const r of rigPositions(contexts)) {
      map.set(
        r.key,
        r.displayNumber === null
          ? `Spare, ${r.context.fleetNumber}`
          : `Position ${r.displayNumber}`,
      );
    }
    return map;
  }, [contexts]);
  const rig = useMemo(() => rigPositions(contexts), [contexts]);
  // Read once on open; the sheet is shut while the review shows.
  const [photoCounts, setPhotoCounts] = useState<ReadonlyMap<string, number>>(new Map());
  useEffect(() => {
    let alive = true;
    heldPhotoCounts(draft.clientUuid).then(
      (m) => {
        if (alive) setPhotoCounts(m);
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [draft.clientUuid]);
  // A cell not in the rig is named by its unit, as the flags are below.
  const placeOf = (cell: string, vehicleId: string) =>
    whereOf.get(cell) ??
    contexts.find((c) => c.vehicleId === vehicleId)?.fleetNumber ??
    "This vehicle";
  const rows = reviewRows(rig, draft, photoCounts, (cell) =>
    placeOf(cell, cell.slice(0, cell.indexOf(":"))),
  );

  const flagged = [
    ...draft.warnings
      .filter(raised)
      .map((w) => ({ key: `rig-${w.code}`, where: "This vehicle", ...w })),
    ...Object.values(draft.positions).flatMap((p) => {
      const cell = cellKey(p.vehicleId, p.positionId);
      // The fallback names the unit rather than guessing at a position: a
      // draft entry whose cell is not in the rig is a defect, and inventing
      // "Spare" for it would send the driver to the wrong wheel.
      return p.warnings.filter(raised).map((w) => ({
        key: `${cell}-${w.code}`,
        where: placeOf(cell, p.vehicleId),
        ...w,
      }));
    }),
  ];

  return (
    <section className="cap-screen" aria-labelledby="review-heading">
      <header className="cap-screen-head">
        <p className="cap-eyebrow">Before you send</p>
        <h1 id="review-heading" className="cap-screen-title">
          Review
        </h1>
        <p className="cap-screen-sub">
          {done} of {total} positions done · {elapsedWords(draft.startedAt, openedAt)}
        </p>
        {resumedStartedAt !== null && (
          <p className="cap-screen-sub">Started {tenantInstant(resumedStartedAt)}</p>
        )}
      </header>

      {/* FR-INS-065: which unit is short, not just how many are missing. */}
      <ul className="cap-tally">
        {units.map((u) => (
          <li key={u.vehicleId} className="cap-tally-row">
            <span className="cap-tally-id">{u.fleetNumber}</span>
            <span className="cap-tally-count">
              {u.done}/{u.total}
            </span>
            {/* NFR-USE-009: the shortfall is in words, not a colour. */}
            <span className="cap-tally-note">
              {u.done === u.total ? "all done" : `${u.total - u.done} left`}
            </span>
          </li>
        ))}
      </ul>

      <h2 className="cap-eyebrow">What the app found</h2>
      {flagged.length === 0 && rows.length === 0 ? (
        <p className="cap-hint">Nothing to flag.</p>
      ) : (
        <ul className="tr-list cap-flags">
          {rows.map((r) => (
            <li key={r.key}>
              <ListRow
                title={r.where}
                meta={r.words}
                data-review-kind={r.key.slice(r.key.lastIndexOf("-") + 1)}
                onClick={() => onOpen(r.cell)}
                disabled={submitting}
              />
            </li>
          ))}
          {/* The requirement id as a data attribute, never rendered text:
              CR-010/OR-LEG-001 govern what a driver sees. A test keyed on
              the friendly name would fail on the next copy edit. */}
          {flagged.map((f) => (
            <li key={f.key} data-warning-code={f.code}>
              <ListRow
                title={f.where}
                meta={WARNING_NAME[f.code]}
                trailing={
                  f.enteredValue !== null ? (
                    <span className="cap-flag-val">{groupWhole(f.enteredValue)}</span>
                  ) : undefined
                }
              />
            </li>
          ))}
        </ul>
      )}

      {/* FR-INS-030a/FR-INS-030b are different fields with different destinations
          (workshop queue vs tyre controller); the label must say which or
          drivers use whichever box is nearer. */}
      {/* A hint sits inside its label, so a box's accessible name is every
          word its label shows. */}
      <div className="cap-field">
        <label htmlFor={commentId}>
          <span className="cap-field-label">Comments about the tyres</span>
        </label>
        <TextArea
          id={commentId}
          size="glove"
          rows={2}
          disabled={submitting}
          value={comment}
          onChange={(e) => {
            setComment(e.target.value);
            onText({ comment: e.target.value || null });
          }}
        />
      </div>
      <div className="cap-field">
        <label htmlFor={defectId}>
          <span className="cap-field-label">Anything else wrong with the vehicle?</span>
          <span className="cap-hint">Goes to the workshop, not the tyre office.</span>
        </label>
        <TextArea
          id={defectId}
          size="glove"
          rows={2}
          disabled={submitting}
          value={defect}
          onChange={(e) => {
            setDefect(e.target.value);
            onText({ defectReport: e.target.value || null });
          }}
        />
      </div>

      <Button
        variant="primary"
        size="glove"
        block
        // 000023 refuses an empty readings array, and the outbox reads that
        // refusal as permanent, so an inspection sent with nothing captured
        // could never drain from the queue.
        disabled={done === 0 || submitting}
        onClick={() => onSubmit({ comment: comment || null, defectReport: defect || null })}
      >
        Submit inspection
      </Button>
      {done === 0 && <p className="cap-hint">Capture at least one position before you send.</p>}
      <Button variant="secondary" size="glove" block disabled={submitting} onClick={onBack}>
        ‹ Back to the vehicle
      </Button>
    </section>
  );
}
