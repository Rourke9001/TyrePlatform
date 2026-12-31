import { useId, useState } from "react";

import type { UnitInspection } from "../../api/inspections";
import type { FitWarning, Unit, UnitPosition } from "../../api/units";
import { useCan } from "../../auth/actorContext";
import { useTenantDate } from "../../time/tenantTime";
import { Card } from "../../ui/Card";
import { KeyValue } from "../../ui/KeyValue";
import { TreadText } from "../../ui/TreadText";
import { useRefused } from "../useRefused";
import type { PositionState } from "./condition.view";
import { FitForm } from "./FitForm";
import { treadText } from "./inspection.view";
import { LatestReading } from "./LatestReading";
import { orientationLabel } from "./vocabulary";
import { RemoveForm } from "./RemoveForm";
import { lastTreadCell } from "./unit.view";

export type ActedSummary =
  | { kind: "fit"; code: string; fitmentId: string; warnings: FitWarning[] }
  | { kind: "remove"; code: string; fitmentId: string };

export function PositionPanel({
  unit,
  position,
  state,
  latest = null,
}: {
  unit: Unit;
  position: UnitPosition;
  state?: PositionState;
  latest?: UnitInspection | null;
}) {
  const canManage = useCan("ManageAssets");
  const asDate = useTenantDate();
  const lastReadingHeading = useId();

  const [acted, setActed] = useState<ActedSummary | null>(null);
  const { refused, setRefused, line } = useRefused();

  function handleRefused(message: string) {
    setRefused(message);
    if (message !== "") {
      setActed(null);
    }
  }

  const currentFitmentId = position.fitment?.fitmentId ?? null;
  const [seenFitmentId, setSeenFitmentId] = useState(currentFitmentId);
  if (seenFitmentId !== currentFitmentId) {
    setSeenFitmentId(currentFitmentId);
    setRefused("");
  }

  const warnings = acted?.kind === "fit" ? acted.warnings : [];
  const actedStillHolds =
    acted !== null && (position.fitment === null || position.fitment.fitmentId === acted.fitmentId);

  const lastReading = position.fitment?.lastReading ?? null;
  const drawnByLatest =
    lastReading !== null &&
    state?.why === "read" &&
    state.reading?.readingId === lastReading.readingId;
  const showLastReading = lastReading !== null && !drawnByLatest && lastReading.treadsMm.length > 0;

  return (
    <Card padding="md" aria-label={`Position ${position.code}`} title={`Position ${position.code}`}>
      {position.fitment === null ? (
        <p className="unit-panel-empty">No tyre is fitted here.</p>
      ) : (
        <KeyValue
          className="unit-panel-facts"
          maxColumns={3}
          items={[
            { label: "Tyre", value: position.fitment.displayCode, mono: true },
            { label: "Size", value: position.fitment.sizeName ?? "—", mono: true },
            { label: "Retreads", value: position.fitment.retreadCount },
            { label: "Orientation", value: orientationLabel(position.fitment.mountOrientation) },
            { label: "Fitted", value: asDate(position.fitment.fittedAt) },
            { label: "Last tread", value: lastTreadCell(position.fitment) },
          ]}
        />
      )}

      {showLastReading && lastReading !== null && (
        <div className="unit-latest" role="group" aria-labelledby={lastReadingHeading}>
          <h3 className="unit-latest-heading" id={lastReadingHeading}>
            Last tread readings
          </h3>
          <p className="unit-latest-line">
            <TreadText {...treadText({ ...lastReading, side: position.side })} underTreadTitle />
          </p>
        </div>
      )}

      <LatestReading unitId={unit.id} state={state} latest={latest} />

      {canManage && position.fitment === null && (
        <FitForm unit={unit} position={position} onActed={setActed} onRefused={handleRefused} />
      )}

      {canManage && position.fitment !== null && (
        <RemoveForm
          key={currentFitmentId}
          unit={unit}
          position={position}
          onActed={setActed}
          onRefused={handleRefused}
        />
      )}

      {acted?.kind === "fit" && actedStillHolds && (
        <p role="status">{`${acted.code} was fitted to ${position.code}.`}</p>
      )}
      {acted?.kind === "remove" && actedStillHolds && (
        <p role="status">{`${acted.code} was removed from ${position.code}.`}</p>
      )}

      {warnings.length > 0 && (
        <ul role="status" aria-label="Warnings" className="unit-panel-warnings">
          {warnings.map((w) => (
            <li key={w.code} data-warning-code={w.code}>
              {w.message}
            </li>
          ))}
        </ul>
      )}

      {refused !== "" && (
        <p role="alert" ref={line}>
          {refused}
        </p>
      )}
    </Card>
  );
}
