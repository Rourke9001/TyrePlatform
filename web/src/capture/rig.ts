import type { CaptureContext, CapturePosition } from "./captureContext";
import type { CellKey, Draft } from "./draft";
import { cellKey } from "./draft";
import { historyWarnings } from "./history";
import { absentCells, capturedCells } from "./payload";
import type { Severity } from "./warnings";
import { governingTread, positionWarnings, severityFor, treadsRead } from "./warnings";
import type { UnitLabels } from "../units/units";

export interface RigPosition {
  position: CapturePosition;
  key: CellKey;
  context: CaptureContext;
  displayNumber: number | null;
}

export function capturedPositions(context: CaptureContext): CapturePosition[] {
  return context.positions.filter((p) => !p.isSpare || context.config.captureSpares);
}

export function rigPositions(contexts: CaptureContext[]): RigPosition[] {
  let running = 0;
  return contexts.flatMap((context) =>
    [...capturedPositions(context)]
      .sort((a, b) => a.sequence - b.sequence)
      .map((position) => ({
        position,
        key: cellKey(position.vehicleId, position.id),
        context,
        displayNumber: position.isSpare ? null : ++running,
      })),
  );
}

export function splitSpares(positions: RigPosition[]): {
  running: RigPosition[];
  spares: RigPosition[];
} {
  return {
    running: positions.filter((r) => r.displayNumber !== null),
    spares: positions.filter((r) => r.displayNumber === null),
  };
}

export function nextOutstanding(
  positions: RigPosition[],
  doneCells: ReadonlySet<CellKey>,
  afterCell: CellKey,
): RigPosition | null {
  const { running, spares } = splitSpares(positions);
  const order = [...running, ...spares];
  const outstanding = (r: RigPosition) => !doneCells.has(r.key);
  const from = order.findIndex((r) => r.key === afterCell);
  return order.slice(from + 1).find(outstanding) ?? order.find(outstanding) ?? null;
}

export interface UnitCompleteness {
  vehicleId: string;
  fleetNumber: string;
  done: number;
  total: number;
}

export function completenessByUnit(
  contexts: CaptureContext[],
  doneCells: ReadonlySet<CellKey>,
  absentCells: ReadonlySet<CellKey>,
): UnitCompleteness[] {
  return contexts.map((context) => {
    const cells = capturedPositions(context)
      .map((p) => cellKey(p.vehicleId, p.id))
      .filter((c) => !absentCells.has(c));
    return {
      vehicleId: context.vehicleId,
      fleetNumber: context.fleetNumber,
      done: cells.filter((c) => doneCells.has(c)).length,
      total: cells.length,
    };
  });
}

export interface Progress {
  rig: RigPosition[];
  byCell: Map<CellKey, RigPosition>;
  doneCells: Set<CellKey>;
  absent: Set<CellKey>;
  units: UnitCompleteness[];
  doneCount: number;
  totalPositions: number;
  severityOf: (cell: CellKey) => Severity;
  governingOf: (cell: CellKey) => number | null;
}

export function deriveProgress(
  contexts: CaptureContext[] | null,
  draft: Draft | null,
  openedAt: number,
  labels: UnitLabels,
): Progress {
  const rig = contexts ? rigPositions(contexts) : [];
  const byCell = new Map(rig.map((r) => [r.key, r]));
  const doneCells = draft ? capturedCells(draft) : new Set<CellKey>();
  const absent = draft ? absentCells(draft) : new Set<CellKey>();
  const units = contexts ? completenessByUnit(contexts, doneCells, absent) : [];
  const doneCount = units.reduce((n, u) => n + u.done, 0);
  const totalPositions = units.reduce((n, u) => n + u.total, 0);

  function severityOf(cell: CellKey): Severity {
    const saved = draft?.positions[cell];
    const r = byCell.get(cell);
    if (!saved || !r) return "unmeasured";
    const entry = { treads: saved.treads, pressureKpa: saved.pressureKpa };
    return severityFor(
      [
        ...positionWarnings(entry, r.position, r.context.config, labels),
        ...historyWarnings(entry, r.position, r.context, new Date(openedAt)),
      ],
      treadsRead(saved.treads),
    );
  }

  function governingOf(cell: CellKey): number | null {
    return governingTread(draft?.positions[cell]?.treads ?? []);
  }

  return {
    rig,
    byCell,
    doneCells,
    absent,
    units,
    doneCount,
    totalPositions,
    severityOf,
    governingOf,
  };
}
