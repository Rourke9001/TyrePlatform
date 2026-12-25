import type { Unit } from "../../api/units";
import { AxleDiagram } from "../../ui/AxleDiagram";
import type { PositionState } from "./condition.view";
import { diagramUnit } from "./unit.view";

export function UnitPlan({
  unit,
  states,
  selectedId,
  onSelect,
}: {
  unit: Unit;
  states?: Map<string, PositionState>;
  selectedId: string | null;
  onSelect: (positionId: string) => void;
}) {
  return (
    <AxleDiagram
      className="unit-plan"
      role="group"
      aria-label="Unit plan view"
      units={[diagramUnit(unit, states)]}
      selectedId={selectedId ?? ""}
      onSelect={(position) => onSelect(position.id)}
    />
  );
}
