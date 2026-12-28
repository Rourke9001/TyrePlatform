import { Link } from "react-router";

import type { ExceptionRow } from "../../api/dashboard";
import type { UnitInspection } from "../../api/inspections";
import type { ReadingFinding } from "../../api/units";
import { exceptionClosureLabel, severityLabel } from "../../domain/vocabulary";
import { formatTreadAge } from "../../format/treadAge";
import { TreadReadings } from "../../ui/TreadReadings";
import { useUnitLabels } from "../../units/units";
import type { PositionState } from "./condition.view";
import { pressureText, readingCells } from "./inspection.view";

function markStatus(mark: ReadingFinding, open: ExceptionRow[]): string {
  const raised = open.find((row) => row.ruleCode === mark.ruleCode);
  if (raised !== undefined) return `open as ${severityLabel(raised.severity)}`;
  return mark.closedByHand ? exceptionClosureLabel("BY_HAND") : "no exception open";
}

export function LatestReading({
  unitId,
  state,
  latest,
}: {
  unitId: string;
  state: PositionState | undefined;
  latest: UnitInspection | null;
}) {
  const units = useUnitLabels();
  if (state === undefined || state.why === "empty") return null;

  const { exceptions, marks, note, reading } = state;

  return (
    <div className="unit-latest">
      <h3 className="unit-latest-heading">Latest inspection</h3>
      {latest === null && <p className="unit-note">No inspection has read this unit yet.</p>}
      {note !== null && <p className="unit-note">{note}</p>}
      {reading !== null &&
        (reading.treadsMm.length === 0 ? (
          <p className="unit-note">No tread entered.</p>
        ) : (
          <TreadReadings {...readingCells(reading)} governingText="Lowest" />
        ))}
      {reading !== null && (
        <p className="unit-latest-line">{pressureText(reading, units.pressure)}</p>
      )}
      {reading !== null && latest !== null && (
        <p className="unit-latest-line">Read {formatTreadAge(latest.ageDays)}</p>
      )}
      {exceptions.length > 0 && (
        <ul className="unit-latest-rules" aria-label="Open exceptions">
          {exceptions.map((row) => (
            <li key={`${row.ruleCode}-${row.subjectId}`}>
              {`${row.ruleName}: ${severityLabel(row.severity)}`}
            </li>
          ))}
        </ul>
      )}
      {marks.length > 0 && (
        <>
          <p className="unit-note">
            {exceptions.length > 0
              ? "The last reading also shows:"
              : "No open exceptions on this position. This tyre has the colour of its last reading:"}
          </p>
          <ul className="unit-latest-rules" aria-label="From the last reading">
            {marks.map((mark) => (
              <li key={mark.ruleCode}>
                {`${mark.ruleName}: ${severityLabel(mark.severity)}, ${markStatus(mark, exceptions)}`}
              </li>
            ))}
          </ul>
        </>
      )}
      {exceptions.length === 0 && state.condition === "ok" && (
        <p className="unit-note">No open exceptions on this position.</p>
      )}
      {latest !== null && state.why !== "fitted-since" && (
        <Link to={`/fleet/units/${unitId}/inspections/${latest.inspectionId}`}>
          Open the inspection
        </Link>
      )}
    </div>
  );
}
