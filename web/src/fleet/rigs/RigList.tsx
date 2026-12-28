import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Link } from "react-router";

import { endRig, fetchRigs, type Rig } from "../../api/combinations";
import { getDevTenantId } from "../../api/devTenant";
import type { RefusalWording } from "../../api/refusal";
import { useCan } from "../../auth/actorContext";
import { useTenantDate } from "../../time/tenantTime";
import { AndList } from "../../ui/AndList";
import { Banner } from "../../ui/Banner";
import { Button } from "../../ui/Button";
import { CannotBeUndone } from "../../ui/CannotBeUndone";
import { Card } from "../../ui/Card";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { TableScroll } from "../../ui/DataTable";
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
        {one ? trailers : "them"}. <CannotBeUndone />
      </p>
    </>
  );
}

export function RigList() {
  const asDate = useTenantDate();
  const tenantKey = getDevTenantId() ?? "default";
  const canEnd = useCan("ManageAssignments");

  const rigs = useQuery({ queryKey: rigsKey(tenantKey), queryFn: fetchRigs });

  const [asked, setAsked] = useState<Rig | null>(null);
  const pressed = useRef<HTMLButtonElement>(null);

  const end = useFormMutation({
    mutate: (rigId: string) => endRig(rigId, {}),
    invalidate: [rigsKey(tenantKey), vehiclesKey(tenantKey)],
    onSuccess: () => setAsked(null),
  });

  return (
    <>
      {rigs.isPending && <p>Loading…</p>}

      {rigs.isError && (
        <Banner
          tone="critical"
          title={<h2 className="fleet-banner-heading">Rigs didn&apos;t load</h2>}
          action={<Button onClick={() => void rigs.refetch()}>Retry</Button>}
        >
          The server could not be reached. Check your connection, then retry.
        </Banner>
      )}

      {end.isSuccess && end.result && (
        <p role="status">Rig ended for {end.result.motiveFleetNumber}.</p>
      )}
      {asked !== null && (
        <ConfirmDialog
          open
          title={
            <>
              End the rig of <Whole>{asked.motiveFleetNumber}</Whole>?
            </>
          }
          action="End rig"
          keep={towedBy(asked).length === 1 ? "Keep it coupled" : "Keep them coupled"}
          busy={end.isPending}
          refusal={<RefusalAlert error={end.error} wording={END_WORDING} />}
          onConfirm={() => end.submit(asked.id)}
          onClose={() => setAsked(null)}
          returnTo={pressed}
        >
          <WhatEnds rig={asked} />
        </ConfirmDialog>
      )}

      {rigs.isSuccess && (
        <>
          <h2 className="fleet-section-title">Open rigs</h2>
          {(() => {
            const open = rigs.data.filter((r) => r.effectiveTo === null);
            return open.length === 0 ? (
              <p className="fleet-note">
                No open rigs. A unit not in a rig is inspected on its own.
              </p>
            ) : (
              <Card padding="none">
                <TableScroll label="Open rigs table">
                  <table className="fleet-table">
                    <thead>
                      <tr>
                        <th scope="col">Motive</th>
                        <th scope="col">Rig</th>
                        <th scope="col">Since</th>
                        {canEnd && <th scope="col">Actions</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {open.map((rig) => (
                        <tr key={rig.id}>
                          <th scope="row" data-mono="true">
                            <Link to={`/fleet/units/${rig.motiveVehicleId}`}>
                              {rig.motiveFleetNumber}
                            </Link>
                          </th>
                          <TrainCell rig={rig} />
                          <td data-nowrap="true">{asDate(rig.effectiveFrom)}</td>
                          {canEnd && (
                            <td>
                              <Button
                                onClick={(e) => {
                                  pressed.current = e.currentTarget;
                                  end.reset();
                                  setAsked(rig);
                                }}
                              >
                                End rig
                              </Button>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableScroll>
              </Card>
            );
          })()}

          <h2 className="fleet-section-title">Ended rigs</h2>
          {(() => {
            const ended = rigs.data.filter((r) => r.effectiveTo !== null);
            return ended.length === 0 ? (
              <p className="fleet-note">No ended rigs yet.</p>
            ) : (
              <Card padding="none">
                <TableScroll label="Ended rigs table">
                  <table className="fleet-table">
                    <thead>
                      <tr>
                        <th scope="col">Motive</th>
                        <th scope="col">Rig</th>
                        <th scope="col">Since</th>
                        <th scope="col">Until</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ended.map((rig) => (
                        <tr key={rig.id}>
                          <th scope="row" data-mono="true">
                            <Link to={`/fleet/units/${rig.motiveVehicleId}`}>
                              {rig.motiveFleetNumber}
                            </Link>
                          </th>
                          <TrainCell rig={rig} />
                          <td data-nowrap="true">{asDate(rig.effectiveFrom)}</td>
                          <td data-nowrap="true">{rig.effectiveTo && asDate(rig.effectiveTo)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableScroll>
              </Card>
            );
          })()}
        </>
      )}
    </>
  );
}
