import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Link } from "react-router";

import { ApiError } from "../../api/apiError";
import { fetchRigs } from "../../api/combinations";
import { getDevTenantId } from "../../api/devTenant";
import { fetchUnit, fetchUnitFitments } from "../../api/units";
import { useCan } from "../../auth/actorContext";
import { severityLabel } from "../../domain/vocabulary";
import { useRecordTitle } from "../../shell/pageTitle";
import { useTenantDate, useTenantInstant } from "../../time/tenantTime";
import { Banner } from "../../ui/Banner";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { PageHeader } from "../../ui/PageHeader";
import { unitTyresFitted } from "../tyresFitted.view";
import { positionStates, unitLevelExceptions } from "./condition.view";
import { FitmentHistory } from "./FitmentHistory";
import { useUnitCondition } from "./inspections.data";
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
import { rigsKey, unitFitmentsKey, unitKey } from "./queryKeys";
import "./unit.css";

export function UnitDetail({ unitId }: { unitId: string }) {
  const canManage = useCan("ManageAssets");
  const canAssign = useCan("ManageAssignments");
  const tenantKey = getDevTenantId() ?? "default";
  const asDate = useTenantDate();
  const asInstant = useTenantInstant();
  const heading = useRef<HTMLHeadingElement>(null);
  const [selectedPositionId, setSelectedPositionId] = useState<string | null>(null);

  const unit = useQuery({ queryKey: unitKey(unitId), queryFn: () => fetchUnit(unitId) });
  const rigs = useQuery({ queryKey: rigsKey(tenantKey), queryFn: fetchRigs });
  const fitments = useQuery({
    queryKey: unitFitmentsKey(unitId),
    queryFn: () => fetchUnitFitments(unitId),
  });
  const condition = useUnitCondition(unitId);
  const refused =
    unit.error instanceof ApiError && (unit.error.status === 403 || unit.error.status === 404);
  useRecordTitle(!refused && unit.data !== undefined ? `Unit ${unit.data.fleetNumber}` : null);

  if (unit.isPending) return <p className="unit-note">Loading…</p>;

  if (refused || unit.data === undefined) {
    return (
      <Banner
        tone="critical"
        title={<h2 className="unit-banner-heading">Unit didn&apos;t load</h2>}
        action={
          <Button variant="primary" onClick={() => void unit.refetch()}>
            Retry
          </Button>
        }
      >
        <p className="unit-banner-body">
          The server could not be reached. Check your connection, then retry.
        </p>
      </Banner>
    );
  }

  const retryUnit = async (button: HTMLElement) => {
    const { isSuccess } = await unit.refetch();
    const focused = document.activeElement;
    if (isSuccess && (focused === button || focused === document.body)) heading.current?.focus();
  };
  const selected = unit.data.positions.find((p) => p.id === selectedPositionId) ?? null;
  const states = condition.data && positionStates(unit.data, condition.data, asDate, asInstant);
  const unitRules = condition.data ? unitLevelExceptions(condition.data) : [];
  const openRig = (rigs.data ?? []).find(
    (r) => r.effectiveTo === null && r.members.some((m) => m.vehicleId === unit.data.id),
  );
  const siblings = openRig?.members.filter((m) => m.vehicleId !== unit.data.id) ?? [];
  const tyresFitted = unitTyresFitted(unit.data.tyresFitted, unit.data.positionsExpected);

  return (
    <section className="unit-detail tr-stack" aria-labelledby="unit-heading">
      <PageHeader
        title={unit.data.fleetNumber}
        headingId="unit-heading"
        headingRef={heading}
        description={[
          unit.data.registration ?? "No registration",
          unit.data.configurationName,
          ...(unit.data.operatingGroupName !== null ? [unit.data.operatingGroupName] : []),
        ].join(" · ")}
      />
      {unit.isError && (
        <Banner
          tone="warning"
          title="This unit couldn't be refreshed"
          action={
            <Button variant="secondary" onClick={(e) => void retryUnit(e.currentTarget)}>
              Retry
            </Button>
          }
        >
          What&apos;s shown may be out of date. Check your connection, then retry.
        </Banner>
      )}
      {tyresFitted !== null && <p className="unit-detail-fitted">{tyresFitted}</p>}
      {siblings.length > 0 && (
        <p className="unit-detail-rig">
          In a rig with{" "}
          <Link to="/fleet/rigs">{siblings.map((m) => m.fleetNumber).join(", ")}</Link>
        </p>
      )}

      <div className="unit-detail-cols">
        <Card padding="md">
          <UnitPlan
            unit={unit.data}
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
          {condition.isError && (
            <p className="unit-plan-condition">
              <span>
                {condition.data
                  ? "Could not refresh the condition. It may be out of date."
                  : "Condition could not be loaded."}
              </span>{" "}
              <Button
                variant="secondary"
                aria-label="Retry the condition"
                onClick={() => void condition.refetch()}
              >
                Retry
              </Button>
            </p>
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
            unit={unit.data}
            position={selected}
            state={states?.get(selected.id)}
            latest={condition.data?.latest?.inspection ?? null}
          />
        )}
      </div>

      <TripPanel unit={unit.data} />
      <OdometerPanel unit={unit.data} />

      {canManage && <RotateForm unit={unit.data} />}
      {canManage && <UnitEditForm unit={unit.data} />}
      {canManage && <UnitStatusForm unit={unit.data} readAt={unit.dataUpdatedAt} />}

      {canAssign && <ScheduleInspectionForm unit={unit.data} />}
      <UnitTaskList unitId={unitId} />
      <UnitInspectionList unitId={unitId} />

      <Card title="Fitment history" padding="md">
        {fitments.isPending && <p className="unit-note">Loading…</p>}
        {fitments.isError && (
          <p role="alert">The fitment history could not be loaded. Retry from the unit list.</p>
        )}
        {fitments.isSuccess && (
          <FitmentHistory rows={fitments.data} reasonLabels={unit.data.removalReasonLabels} />
        )}
      </Card>
    </section>
  );
}
