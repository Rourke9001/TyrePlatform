import { useEffect, useId, useMemo, useState } from "react";

import { groupThousands, groupWhole } from "../format/groupThousands";
import { plural } from "../format/numbers";
import { useTenantInstant } from "../time/tenantTime";
import { Button } from "../ui/Button";
import { ListRow } from "../ui/ListRow";
import { TextArea } from "../ui/TextArea";
import type { CaptureContext } from "./captureContext";
import type { CellKey, Draft, RecordedWarning } from "./draft";
import { cellKey } from "./draft";
import { type CellPhotoCount, heldPhotoCounts } from "./photoQueue";
import { reviewRows } from "./reviewRows";
import { completenessByUnit, rigPositions } from "./rig";
import { PHOTO_ASKED, type WarningCode } from "./warnings";
import "./capture.css";

const WARNING_NAME: Record<WarningCode, string> = {
  "FR-INS-031a": "Pressure well off target",
  "FR-INS-033": "Big jump on the odometer",
  "FR-INS-034": "Deeper than last time",
  "FR-INS-035": "Wearing fast",
  "FR-INS-036": "At or below the replacement point",
  "FR-INS-037": "Pressure off target",
  "FR-INS-041": "Uneven wear across the tyre",
};

function raised(w: RecordedWarning): w is RecordedWarning & { code: WarningCode } {
  return w.code !== PHOTO_ASKED;
}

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
  doneCells: ReadonlySet<CellKey>;
  absentCells: ReadonlySet<CellKey>;
  resumedStartedAt: string | null;
  onBack: () => void;
  onOpen: (cell: CellKey) => void;
  onText: (patch: { comment: string | null } | { defectReport: string | null }) => void;
  onSubmit: (patch: { comment: string | null; defectReport: string | null }) => void;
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

  const whereOf = useMemo(() => {
    const map = new Map<CellKey, string>();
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
  const [photoCounts, setPhotoCounts] = useState<ReadonlyMap<CellKey, CellPhotoCount>>(new Map());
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
  const placeOf = (cell: CellKey, vehicleId: string) =>
    whereOf.get(cell) ??
    contexts.find((c) => c.vehicleId === vehicleId)?.fleetNumber ??
    "This vehicle";
  const rows = reviewRows(rig, draft, photoCounts, placeOf);

  const flagged = [
    ...draft.warnings
      .filter(raised)
      .map((w) => ({ key: `rig-${w.code}`, where: "This vehicle", ...w })),
    ...Object.values(draft.positions).flatMap((p) => {
      const cell = cellKey(p.vehicleId, p.positionId);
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
          {done} of {plural(total, "position", "positions")} done ·{" "}
          {elapsedWords(draft.startedAt, openedAt)}
        </p>
        {resumedStartedAt !== null && (
          <p className="cap-screen-sub">Started {tenantInstant(resumedStartedAt)}</p>
        )}
      </header>

      <ul className="cap-tally">
        {units.map((u) => (
          <li key={u.vehicleId} className="cap-tally-row">
            <span className="cap-tally-id">{u.fleetNumber}</span>
            <span className="cap-tally-count">
              {u.done}/{u.total}
            </span>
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
