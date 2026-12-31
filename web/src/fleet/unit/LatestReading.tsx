import { Link } from "react-router";

import type { UnitInspection } from "../../api/inspections";
import { formatTreadAge } from "../../format/treadAge";
import { TreadText } from "../../ui/TreadText";
import { useUnitLabels } from "../../units/units";
import type { PositionState } from "./condition.view";
import { pressureText, treadText } from "./inspection.view";

function ProblemList({ name, lines }: { name: string; lines: string[] }) {
  return (
    <ul className="unit-latest-rules" aria-label={name}>
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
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

  const { openProblems, lastReadingProblems, note, reading } = state;

  return (
    <div className="unit-latest">
      <h3 className="unit-latest-heading">Latest inspection</h3>
      {latest === null && <p className="unit-note">No inspection has read this unit yet.</p>}
      {note !== null && <p className="unit-note">{note}</p>}
      {reading !== null &&
        (reading.treadsMm.length === 0 ? (
          <p className="unit-note">No tread entered.</p>
        ) : (
          <p className="unit-latest-line">
            <TreadText {...treadText(reading)} />
          </p>
        ))}
      {reading !== null && (
        <p className="unit-latest-line">{pressureText(reading, units.pressure)}</p>
      )}
      {reading !== null && latest !== null && (
        <p className="unit-latest-line">Read {formatTreadAge(latest.ageDays)}</p>
      )}
      {openProblems.length > 0 && <ProblemList name="Open exceptions" lines={openProblems} />}
      {lastReadingProblems.length > 0 && (
        <>
          <p className="unit-note">
            {openProblems.length > 0
              ? "The last reading also shows:"
              : "No open exceptions on this position. This tyre has the colour of its last reading:"}
          </p>
          <ProblemList name="From the last reading" lines={lastReadingProblems} />
        </>
      )}
      {openProblems.length === 0 && state.condition === "ok" && (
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
