import { usePrefetchQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";

import type { Rig } from "../../api/combinations";
import type { UnitCondition } from "../../api/inspections";
import type { Unit } from "../../api/units";
import { useCan } from "../../auth/actorContext";
import { severityLabel } from "../../domain/vocabulary";
import { Load } from "../../office/Load";
import { itsColours, itsFitments, theRigs, thisTruck } from "../../office/reads";
import { useRecordTitle } from "../../shell/pageTitle";
import { useTenantDate, useTenantInstant } from "../../time/tenantTime";
import { Card } from "../../ui/Card";
import { PageHeader } from "../../ui/PageHeader";
import { unitTyresFitted } from "../tyresFitted.view";
import { positionStates, unitLevelExceptions } from "./condition.view";
import { FitmentHistory } from "./FitmentHistory";
import { OdometerPanel } from "./OdometerPanel";
import { PositionPanel } from "./PositionPanel";
import { RotateForm } from "./RotateForm";
import { ScheduleInspectionForm } from "./ScheduleInspectionForm";
import { TripPanel } from "./TripPanel";
import { UnitEditForm } from "./UnitEditForm";
import { UnitInspectionList } from "./UnitInspectionList";
import { UnitPlan } from "./UnitPlan";
import { UnitStatusForm } from "./UnitStatusForm";
import { UnitTaskList } from "./UnitTaskList";
import { coupledTo } from "./unit.view";
import "./unit.css";

export function UnitDetail({ unitId }: { unitId: string }) {
  usePrefetchQuery(theRigs());
  usePrefetchQuery(itsFitments(unitId));
  usePrefetchQuery(itsColours(unitId));
  return (
    <Load of={thisTruck(unitId)}>
      {(unit, { readAt }) => <Truck unit={unit} readAt={readAt} />}
    </Load>
  );
}

function Truck({ unit, readAt }: { unit: Unit; readAt: number }) {
  useRecordTitle(`Unit ${unit.fleetNumber}`);
  const canManage = useCan("ManageAssets");
  const canAssign = useCan("ManageAssignments");
  const tyresFitted = unitTyresFitted(unit.tyresFitted, unit.positionsExpected);

  return (
    <section className="unit-detail tr-stack" aria-labelledby="unit-heading">
      <PageHeader
        title={unit.fleetNumber}
        headingId="unit-heading"
        description={[
          unit.registration ?? "No registration",
          unit.configurationName,
          ...(unit.operatingGroupName !== null ? [unit.operatingGroupName] : []),
        ].join(" · ")}
      />
      {tyresFitted !== null && <p className="unit-detail-fitted">{tyresFitted}</p>}
      <Load of={theRigs()} beside quietWhileLoading>
        {(rigs) => <RigLine unit={unit} rigs={rigs ?? []} />}
      </Load>

      <Load of={itsColours(unit.id)} beside>
        {(condition) => <PlanAndPosition unit={unit} condition={condition} />}
      </Load>

      <TripPanel unit={unit} />
      <OdometerPanel unit={unit} />

      {canManage && <RotateForm unit={unit} />}
      {canManage && <UnitEditForm unit={unit} readAt={readAt} />}
      {canManage && <UnitStatusForm unit={unit} readAt={readAt} />}

      {canAssign && <ScheduleInspectionForm unit={unit} />}
      <UnitTaskList unitId={unit.id} />
      <UnitInspectionList unitId={unit.id} />

      <Card title="Fitment history" padding="md">
        <Load of={itsFitments(unit.id)}>
          {(rows) => <FitmentHistory rows={rows} reasonLabels={unit.removalReasonLabels} />}
        </Load>
      </Card>
    </section>
  );
}

function RigLine({ unit, rigs }: { unit: Unit; rigs: Rig[] }) {
  const others = coupledTo(unit.id, rigs);
  return (
    others.length > 0 && (
      <p className="unit-detail-rig">
        In a rig with <Link to="/fleet/rigs">{others.map((m) => m.fleetNumber).join(", ")}</Link>
      </p>
    )
  );
}

function PlanAndPosition({ unit, condition }: { unit: Unit; condition: UnitCondition | null }) {
  const canManage = useCan("ManageAssets");
  const asDate = useTenantDate();
  const asInstant = useTenantInstant();
  const [selectedPositionId, setSelectedPositionId] = useState<string | null>(null);
  const selected = unit.positions.find((p) => p.id === selectedPositionId) ?? null;
  const states =
    condition === null ? undefined : positionStates(unit, condition, asDate, asInstant);
  const unitRules = condition === null ? [] : unitLevelExceptions(condition);

  return (
    <div className="unit-detail-cols">
      <Card padding="md">
        <UnitPlan
          unit={unit}
          states={states}
          selectedId={selectedPositionId}
          onSelect={setSelectedPositionId}
        />
        {unitRules.length > 0 && (
          <ul className="unit-plan-rules" aria-label="Open exceptions on the whole unit">
            {unitRules.map((row) => (
              <li key={row.ruleCode}>{`${row.ruleName}: ${severityLabel(row.severity)}`}</li>
            ))}
          </ul>
        )}
      </Card>

      {selected === null ? (
        <Card padding="md">
          <p className="unit-panel-empty">
            {canManage
              ? "Pick a position on the plan to fit or remove a tyre."
              : "Pick a position on the plan to see its tyre."}
          </p>
        </Card>
      ) : (
        <PositionPanel
          key={selected.id}
          unit={unit}
          position={selected}
          state={states?.get(selected.id)}
          latest={condition?.latest?.inspection ?? null}
        />
      )}
    </div>
  );
}
