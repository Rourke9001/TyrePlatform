import { diagramSide } from "../domain/side";
import { AxleDiagram, type DiagramPosition, type DiagramUnit } from "../ui/AxleDiagram";
import type { Condition } from "../ui/condition";
import type { CellKey } from "./draft";
import { placeWords } from "./place";
import type { Severity } from "./warnings";
import type { RigPosition } from "./rig";
import { splitSpares } from "./rig";
import "./capture.css";

interface Props {
  positions: RigPosition[];
  severityOf: (cell: CellKey) => Severity;
  governingOf: (cell: CellKey) => number | null;
  onOpen: (cell: CellKey) => void;
  activeKey: CellKey | null;
  absentCells: ReadonlySet<CellKey>;
}

interface AxleGroup {
  key: string;
  positions: RigPosition[];
}

interface UnitGroup {
  vehicleId: string;
  fleetNumber: string;
  configLabel: string | null;
  axles: AxleGroup[];
}

function groupRig(cells: RigPosition[]): UnitGroup[] {
  const units: UnitGroup[] = [];
  for (const r of cells) {
    let unit = units.find((u) => u.vehicleId === r.position.vehicleId);
    if (!unit) {
      unit = {
        vehicleId: r.position.vehicleId,
        fleetNumber: r.context.fleetNumber,
        configLabel: r.position.unitLabel,
        axles: [],
      };
      units.push(unit);
    }
    const axleKey = `${r.position.vehicleId}:${r.position.axleNumber}`;
    let axle = unit.axles.find((a) => a.key === axleKey);
    if (!axle) {
      axle = { key: axleKey, positions: [] };
      unit.axles.push(axle);
    }
    axle.positions.push(r);
  }
  return units;
}

const SEVERITY_LABEL: Record<Severity, string> = {
  roadworthy: "OK",
  caution: "Check",
  "below-removal": "Report",
  unmeasured: "Not done",
};

const CONDITION: Record<Severity, Condition> = {
  roadworthy: "ok",
  caution: "near",
  "below-removal": "limit",
  unmeasured: "unread",
};

export function CaptureDiagram({
  positions,
  severityOf,
  governingOf,
  onOpen,
  activeKey,
  absentCells,
}: Props) {
  const { running, spares } = splitSpares(positions);

  const tile = (r: RigPosition): DiagramPosition => {
    const severity = severityOf(r.key);
    const governing = governingOf(r.key);
    const absent = absentCells.has(r.key);
    const name = r.displayNumber === null ? "Spare" : `Position ${r.displayNumber}`;
    const place = placeWords(r);
    return {
      id: r.key,
      label: r.displayNumber === null ? "S" : String(r.displayNumber),
      valueText: absent ? "none" : governing === null ? "—" : `${governing}mm`,
      badgeText: absent ? "No spare" : SEVERITY_LABEL[severity],
      condition: absent ? "nospare" : CONDITION[severity],
      ariaLabel: `${name}, ${r.context.fleetNumber}${absent ? ", no spare" : `, ${SEVERITY_LABEL[severity]}`}${place ? `, ${place}` : ""}`,
      dataPositionId: r.position.id,
      active: activeKey === r.key,
      side: diagramSide(r.position.side),
    };
  };

  const units: DiagramUnit[] = [
    ...groupRig(running).map((unit, i) => ({
      id: unit.vehicleId,
      unitHeading: unit.fleetNumber,
      description: unit.configLabel ?? undefined,
      coupled: i > 0,
      axles: unit.axles.map((axle) => ({ id: axle.key, positions: axle.positions.map(tile) })),
    })),
    ...groupRig(spares).map((unit) => {
      const cells = unit.axles.flatMap((axle) => axle.positions);
      return {
        id: `spare-${unit.vehicleId}`,
        unitHeading: unit.fleetNumber,
        description: cells.length === 1 ? "spare" : "spares",
        axles: [],
        spares: cells.map(tile),
      };
    }),
  ];

  return (
    <AxleDiagram
      units={units}
      onSelect={(tapped) => {
        const cell = positions.find((r) => r.key === tapped.id);
        if (cell) onOpen(cell.key);
      }}
    />
  );
}
