import type { QueryKey } from "@tanstack/react-query";
import { useRef, useState, type FormEvent } from "react";

import { getDevTenantId } from "../../api/devTenant";
import { refusalMessage, type RefusalWording } from "../../api/refusal";
import {
  endTrip,
  startTrip,
  type Driver,
  type NewTrip,
  type Trip,
  type TripBlocker,
  type TripUnit,
} from "../../api/trips";
import type { Unit } from "../../api/units";
import { useCan } from "../../auth/actorContext";
import { Load } from "../../office/Load";
import { dueInspections, itsTrip, theDrivers, theRigs, theUnits } from "../../office/reads";
import { useTenantDate, useTenantInstant } from "../../time/tenantTime";
import { AndList } from "../../ui/AndList";
import { Button } from "../../ui/Button";
import { CannotBeUndone } from "../../ui/CannotBeUndone";
import { Card } from "../../ui/Card";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { Field } from "../../ui/Field";
import { Select, type SelectOption } from "../../ui/Select";
import { Whole } from "../../ui/Whole";
import { RefusalAlert } from "../RefusalAlert";
import { useFormMutation } from "../useFormMutation";
import { DriverPicker } from "./DriverPicker";
import { NominateControl } from "./NominateControl";
import {
  driversKey,
  rigsKey,
  tripBlockersPrefix,
  unitTasksPrefix,
  unitTripsPrefix,
} from "./queryKeys";
import { coupledTo, trailersFor, tripSummary } from "./unit.view";

const TRIP_WORDING: RefusalWording = {
  speakable: ["TY028", "TY017", "TY012", "TY005", "trip_overlaps"],
  forbidden: "You do not have permission to start or end a trip.",
  fallback: "The trip could not be changed. Retry.",
};

function tripWriteKeys(tenantKey: string): QueryKey[] {
  return [
    unitTripsPrefix(),
    unitTasksPrefix(),
    rigsKey(tenantKey),
    driversKey(tenantKey),
    tripBlockersPrefix(),
  ];
}

export function TripPanel({ unit }: { unit: Unit }) {
  return (
    <Card title="Trip" padding="md">
      <Load of={itsTrip(unit.id)} beside>
        {(state) => (
          <>
            {/* Always mounted: screen readers announce a live region when its content
                changes, not when it arrives already filled. */}
            <p aria-live="polite">{state !== null && tripSummary(unit, state)}</p>
            {state !== null &&
              unit.unitKind !== "TRAILER" &&
              (state.trip !== null ? (
                <OnTrip key={state.trip.id} trip={state.trip} />
              ) : (
                <StartTripFormFor unit={unit} />
              ))}
          </>
        )}
      </Load>
    </Card>
  );
}

function OnTrip({ trip }: { trip: Trip }) {
  const canAssign = useCan("ManageAssignments");
  const asInstant = useTenantInstant();
  const tenantKey = getDevTenantId() ?? "default";
  const [asking, setAsking] = useState(false);
  const endButton = useRef<HTMLButtonElement>(null);
  const end = useFormMutation({
    mutate: () => endTrip(trip.id),
    invalidate: tripWriteKeys(tenantKey),
    onSuccess: () => setAsking(false),
  });

  return (
    <>
      <p>
        Started {asInstant(trip.startedAt)}
        {trip.startedBy !== null ? ` by ${trip.startedBy.displayName}` : ""}
      </p>
      <p>
        {trip.trailers.length > 0
          ? `Towing ${trip.trailers.map((t) => t.fleetNumber).join(", ")}`
          : "Towing nothing."}
      </p>
      {canAssign && (
        <Button
          ref={endButton}
          variant="primary"
          onClick={() => {
            end.reset();
            setAsking(true);
          }}
        >
          End trip
        </Button>
      )}
      <ConfirmDialog
        open={asking}
        title={
          <>
            End the trip of <Whole>{trip.motive.fleetNumber}</Whole>?
          </>
        }
        action="End trip"
        keep="Keep it going"
        busy={end.isPending}
        refusal={<RefusalAlert error={end.error} wording={TRIP_WORDING} />}
        onConfirm={() => end.submit(undefined)}
        onClose={() => setAsking(false)}
        returnTo={endButton}
      >
        {trip.trailers.length > 0 && (
          <p>
            <AndList>
              {trip.trailers.map((t) => (
                <Whole key={t.vehicleId}>{t.fleetNumber}</Whole>
              ))}
            </AndList>
            {trip.trailers.length === 1 ? " stays" : " stay"} coupled to it.
          </p>
        )}
        <NextTrip motive={trip.motive} />
        <p>
          <CannotBeUndone />
        </p>
      </ConfirmDialog>
    </>
  );
}

function WaitsFor({ motive, due }: { motive: TripUnit; due: TripBlocker[] }) {
  if (due.length === 0) return null;
  const units = [...new Map(due.map((d) => [d.vehicleId, d.fleetNumber]))];
  const inspections = due.length === 1 ? "inspection" : "inspections";
  const trucksOwn = units.length === 1 && units[0][0] === motive.vehicleId;
  return (
    <>
      The truck cannot start another trip until{" "}
      {trucksOwn ? (
        `its ${inspections}`
      ) : (
        <>
          the {inspections} of{" "}
          <AndList>
            {units.map(([vehicleId, fleetNumber]) => (
              <Whole key={vehicleId}>{fleetNumber}</Whole>
            ))}
          </AndList>
        </>
      )}{" "}
      {due.length === 1 ? "is" : "are"} done.
    </>
  );
}

function NextTrip({ motive }: { motive: TripUnit }) {
  return (
    <Load of={dueInspections(motive.vehicleId, [])} beside>
      {(due) => <p aria-live="polite">{due !== null && <WaitsFor motive={motive} due={due} />}</p>}
    </Load>
  );
}

function StartTripFormFor({ unit }: { unit: Unit }) {
  const canAssign = useCan("ManageAssignments");
  if (!canAssign) return null;
  return (
    <Load of={theDrivers()} beside quietWhileLoading>
      {(drivers) => <StartTripForm unit={unit} drivers={drivers ?? []} />}
    </Load>
  );
}

function StartTripForm({ unit, drivers }: { unit: Unit; drivers: Driver[] }) {
  const tenantKey = getDevTenantId() ?? "default";
  const [driverId, setDriverId] = useState("");
  const [pick, setPick] = useState("");
  const [added, setAdded] = useState<TripUnit[]>([]);
  const addedIds = added.map((trailer) => trailer.vehicleId);
  const driver = drivers.find((d) => d.userId === driverId);

  const start = useFormMutation({
    mutate: (body: NewTrip) => startTrip(body),
    invalidate: tripWriteKeys(tenantKey),
    onSuccess: () => {
      setDriverId("");
      setAdded([]);
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (driver === undefined) return;
    start.submit({
      motiveVehicleId: unit.id,
      driverUserId: driver.userId,
      addTrailers: addedIds,
    });
  }

  // HTML forbids nested forms and NominateControl renders one, so Start sits
  // outside the form and joins it by id.
  return (
    <div className="tr-stack">
      <form id="trip-start" className="unit-form" onSubmit={submit}>
        <DriverPicker
          id="tripDriver"
          label="Driver"
          value={driver?.userId ?? ""}
          onChange={setDriverId}
          placeholder="Choose…"
        />
        <Load of={theRigs()} beside>
          {(rigs) => (
            <>
              <CoupledNow trailers={coupledTo(unit.id, rigs ?? [])} />
              <Load of={theUnits()} beside>
                {(units) => (
                  <AddTrailer
                    offered={trailersFor(unit.id, rigs, units, added)}
                    pick={pick}
                    onPick={setPick}
                    onAdd={(trailer) => {
                      setAdded([...added, trailer]);
                      setPick("");
                    }}
                  />
                )}
              </Load>
            </>
          )}
        </Load>
        {added.length > 0 && (
          <ul className="unit-rows" aria-label="Trailers to add">
            {added.map((trailer) => (
              <li key={trailer.vehicleId}>
                <span>{trailer.fleetNumber}</span>{" "}
                <Button
                  variant="ghost"
                  onClick={() => setAdded(added.filter((a) => a !== trailer))}
                >
                  Remove {trailer.fleetNumber}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </form>

      <div className="unit-form">
        <Load of={dueInspections(unit.id, addedIds)} beside>
          {(due) => (
            <>
              {due !== null && due.length > 0 && <DueBeforeTheTrip due={due} />}
              <Button
                variant="primary"
                type="submit"
                form="trip-start"
                disabled={driver === undefined || due === null || due.length > 0 || start.isPending}
              >
                {start.isPending ? "Starting…" : "Start trip"}
              </Button>
            </>
          )}
        </Load>
      </div>
      {start.error !== null && <p role="alert">{refusalMessage(start.error, TRIP_WORDING)}</p>}
    </div>
  );
}

function CoupledNow({ trailers }: { trailers: TripUnit[] }) {
  return (
    trailers.length > 0 && (
      <p className="unit-hint">Coupled now: {trailers.map((t) => t.fleetNumber).join(", ")}</p>
    )
  );
}

function AddTrailer({
  offered,
  pick,
  onPick,
  onAdd,
}: {
  offered: SelectOption[];
  pick: string;
  onPick: (vehicleId: string) => void;
  onAdd: (trailer: TripUnit) => void;
}) {
  const picked = offered.find((o) => o.value === pick && !o.disabled);
  return (
    <div className="unit-form unit-form--row">
      <Field label="Add a trailer">
        <Select
          id="tripTrailer"
          value={pick}
          onChange={(e) => onPick(e.target.value)}
          options={[{ value: "", label: "Choose…" }, ...offered]}
        />
      </Field>
      <Button
        disabled={picked === undefined}
        onClick={() => {
          if (picked !== undefined) onAdd({ vehicleId: picked.value, fleetNumber: picked.label });
        }}
      >
        Add
      </Button>
    </div>
  );
}

function DueBeforeTheTrip({ due }: { due: TripBlocker[] }) {
  const asDate = useTenantDate();
  return (
    <>
      <p>These inspections are due and must be done before the trip starts:</p>
      <Load of={theDrivers()} beside>
        {(drivers) => (
          <ul className="unit-rows" aria-label="Due inspections">
            {due.map((b) => (
              <li key={b.taskId}>
                <span>
                  {b.fleetNumber}, due {asDate(b.dueAt)}
                </span>
                {drivers !== null && (
                  <NominateControl
                    taskId={b.taskId}
                    unitId={b.vehicleId}
                    drivers={drivers}
                    label={`Driver for ${b.fleetNumber}`}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
      </Load>
    </>
  );
}
