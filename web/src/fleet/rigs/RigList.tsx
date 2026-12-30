import { useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";

import { endRig, type Rig } from "../../api/combinations";
import { getDevTenantId } from "../../api/devTenant";
import type { RefusalWording } from "../../api/refusal";
import { useCan } from "../../auth/actorContext";
import { Load } from "../../office/Load";
import { theRigs } from "../../office/reads";
import { useTenantDate } from "../../time/tenantTime";
import { AndList } from "../../ui/AndList";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { TableScroll } from "../../ui/DataTable";
import { EmptyState } from "../../ui/EmptyState";
import { LinkIcon } from "../../ui/icons/Link";
import { Whole } from "../../ui/Whole";
import { RefusalAlert } from "../RefusalAlert";
import { useFormMutation } from "../useFormMutation";
import { rigsKey, vehiclesKey } from "../unit/queryKeys";
import "../fleet.css";

const END_WORDING: RefusalWording = {
  speakable: ["TY017", "TY012"],
  forbidden: "You do not have permission to end a rig.",
  fallback: "The rig could not be ended. Retry.",
};

function towedBy(rig: Rig): Rig["members"] {
  return rig.members.filter((m) => m.sequence > 1).sort((a, b) => a.sequence - b.sequence);
}

function TrainCell({ rig }: { rig: Rig }) {
  return (
    <td>
      {rig.motiveFleetNumber}
      {towedBy(rig).map((m) => (
        <span key={m.vehicleId}>
          {" › "}
          <span className="rigs-towed">
            {m.descriptor ? `${m.fleetNumber} (${m.descriptor})` : m.fleetNumber}
          </span>
        </span>
      ))}
    </td>
  );
}

function WhatEnds({ rig }: { rig: Rig }) {
  const trailers = towedBy(rig).map((m) => <Whole key={m.vehicleId}>{m.fleetNumber}</Whole>);
  const one = trailers.length === 1;
  return (
    <>
      <p>
        <AndList>{trailers}</AndList> {one ? "is" : "are"} uncoupled.
      </p>
      <p>
        If <Whole>{rig.motiveFleetNumber}</Whole> is on a trip, it goes on without{" "}
        {one ? trailers : "them"}.
      </p>
    </>
  );
}

function RigTable({
  label,
  rigs,
  until = false,
  onEnd,
  answer,
}: {
  label: string;
  rigs: Rig[];
  until?: boolean;
  onEnd?: (rig: Rig, pressed: HTMLButtonElement) => void;
  answer?: (rig: Rig) => ReactNode;
}) {
  const asDate = useTenantDate();
  return (
    <Card padding="none">
      <TableScroll label={label}>
        <table className="fleet-table">
          <thead>
            <tr>
              <th scope="col">Motive</th>
              <th scope="col">Rig</th>
              <th scope="col">Since</th>
              {until && <th scope="col">Until</th>}
              {onEnd && <th scope="col">Actions</th>}
            </tr>
          </thead>
          <tbody>
            {rigs.map((rig) => (
              <tr key={rig.id}>
                <th scope="row" data-mono="true">
                  <Link to={`/fleet/units/${rig.motiveVehicleId}`}>{rig.motiveFleetNumber}</Link>
                </th>
                <TrainCell rig={rig} />
                <td data-nowrap="true">{asDate(rig.effectiveFrom)}</td>
                {until && (
                  <td data-nowrap="true">
                    {rig.effectiveTo === null ? null : asDate(rig.effectiveTo)}
                  </td>
                )}
                {onEnd && (
                  <td>
                    <Button onClick={(e) => onEnd(rig, e.currentTarget)}>End rig</Button>
                    {answer?.(rig)}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
    </Card>
  );
}
export function RigList() {
  const tenantKey = getDevTenantId() ?? "default";
  const canEnd = useCan("ManageAssignments");

  const [asked, setAsked] = useState<Rig | null>(null);
  const [asking, setAsking] = useState(false);
  const pressed = useRef<HTMLButtonElement>(null);

  const end = useFormMutation({
    mutate: (rigId: string) => endRig(rigId, {}),
    invalidate: [rigsKey(tenantKey), vehiclesKey(tenantKey)],
    onSuccess: () => setAsking(false),
  });

  function askToEnd(rig: Rig, button: HTMLButtonElement) {
    pressed.current = button;
    end.reset();
    setAsked(rig);
    setAsking(true);
  }

  const refusal = <RefusalAlert error={end.error} wording={END_WORDING} />;

  return (
    <>
      {end.isSuccess && end.result && (
        <p role="status">Rig ended for {end.result.motiveFleetNumber}.</p>
      )}
      {asked !== null && (
        <ConfirmDialog
          open={asking}
          title={
            <>
              End the rig of <Whole>{asked.motiveFleetNumber}</Whole>?
            </>
          }
          action="End rig"
          cannotBeUndone
          keep={towedBy(asked).length === 1 ? "Keep it coupled" : "Keep them coupled"}
          busy={end.isPending}
          refusal={refusal}
          onConfirm={() => end.submit(asked.id)}
          onClose={() => setAsking(false)}
          returnTo={pressed}
        >
          <WhatEnds rig={asked} />
        </ConfirmDialog>
      )}

      <Load of={theRigs()}>
        {(rigs) => {
          const open = rigs.filter((r) => r.effectiveTo === null);
          const ended = rigs.filter((r) => r.effectiveTo !== null);
          return (
            <>
              <h2 className="fleet-section-title">Open rigs</h2>
              {open.length === 0 ? (
                <EmptyState kind="nothing yet" icon={LinkIcon} title="No open rigs">
                  A unit not in a rig is inspected on its own.
                </EmptyState>
              ) : (
                <RigTable
                  label="Open rigs table"
                  rigs={open}
                  onEnd={canEnd ? askToEnd : undefined}
                  answer={(rig) => !asking && rig.id === asked?.id && refusal}
                />
              )}

              <h2 className="fleet-section-title">Ended rigs</h2>
              {ended.length === 0 ? (
                <EmptyState kind="nothing yet" icon={LinkIcon} title="No ended rigs yet" />
              ) : (
                <RigTable label="Ended rigs table" rigs={ended} until />
              )}
            </>
          );
        }}
      </Load>
    </>
  );
}
