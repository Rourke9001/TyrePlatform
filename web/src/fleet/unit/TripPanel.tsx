import { useQuery, type QueryKey } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import { apiGet } from "../../api/client";
import { fetchRigs } from "../../api/combinations";
import { getDevTenantId } from "../../api/devTenant";
import { refusalMessage, type RefusalWording } from "../../api/refusal";
import {
  endTrip,
  fetchTripBlockers,
  fetchUnitTrip,
  startTrip,
  type NewTrip,
  type Trip,
} from "../../api/trips";
import type { Unit } from "../../api/units";
import type { Vehicle } from "../../api/vehicles";
import { useCan } from "../../auth/actorContext";
import { useTenantDate, useTenantInstant } from "../../time/tenantTime";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { Field } from "../../ui/Field";
import { Select } from "../../ui/Select";
import { useFormMutation } from "../useFormMutation";
import { DriverPicker } from "./DriverPicker";
import { NominateControl } from "./NominateControl";
import { byNaturalCode } from "./naturalOrder";
import {
  driversKey,
  rigsKey,
  tripBlockersKey,
  tripBlockersPrefix,
  unitTasksPrefix,
  unitTripKey,
  unitTripsPrefix,
  vehiclesKey,
} from "./queryKeys";
import { tripSummary } from "./unit.view";

const TRIP_WORDING: RefusalWording = {
  speakable: ["TY028", "TY017", "TY012", "TY005", "trip_overlaps"],
  forbidden: "You do not have permission to start or end a trip.",
  fallback: "The trip could not be changed. Retry.",
};

const CHECK_FAILED = "The due inspections could not be checked.";
const CHECK_WORDING: RefusalWording = {
  speakable: ["TY005"],
  forbidden: CHECK_FAILED,
  fallback: CHECK_FAILED,
};

const RETIRED = new Set(["DISPOSED", "INACTIVE"]);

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
  const trip = useQuery({ queryKey: unitTripKey(unit.id), queryFn: () => fetchUnitTrip(unit.id) });

  return (
    <Card title="Trip" padding="md">
      {trip.isPending && <p className="unit-note">Loading…</p>}
      {trip.isError && (
        <>
          <p role="alert">The trip could not be loaded.</p>
          <Button onClick={() => void trip.refetch()}>Retry</Button>
        </>
      )}
      {/* Always mounted: screen readers announce a live region when its content
          changes, not when it arrives already filled. */}
      <p aria-live="polite">{trip.isSuccess ? tripSummary(unit, trip.data) : ""}</p>
      {trip.isSuccess &&
        unit.unitKind !== "TRAILER" &&
        (trip.data.trip !== null ? (
          <OnTrip trip={trip.data.trip} />
        ) : (
          <StartTripFormFor unit={unit} />
        ))}
    </Card>
  );
}

function OnTrip({ trip }: { trip: Trip }) {
  const canAssign = useCan("ManageAssignments");
  const asInstant = useTenantInstant();
  const tenantKey = getDevTenantId() ?? "default";
  const end = useFormMutation({
    mutate: () => endTrip(trip.id),
    invalidate: tripWriteKeys(tenantKey),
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
        <Button variant="primary" disabled={end.isPending} onClick={() => end.submit(undefined)}>
          {end.isPending ? "Ending…" : "End trip"}
        </Button>
      )}
      {end.error !== null && <p role="alert">{refusalMessage(end.error, TRIP_WORDING)}</p>}
    </>
  );
}

function StartTripFormFor({ unit }: { unit: Unit }) {
  const canAssign = useCan("ManageAssignments");
  return canAssign ? <StartTripForm unit={unit} /> : null;
}

function StartTripForm({ unit }: { unit: Unit }) {
  const tenantKey = getDevTenantId() ?? "default";
  const asDate = useTenantDate();
  const vehicles = useQuery({
    queryKey: vehiclesKey(tenantKey),
    queryFn: () => apiGet<Vehicle[]>("/api/vehicles"),
  });
  const rigs = useQuery({ queryKey: rigsKey(tenantKey), queryFn: () => fetchRigs() });
  const [driverId, setDriverId] = useState("");
  const [pick, setPick] = useState("");
  const [added, setAdded] = useState<string[]>([]);
  const blockers = useQuery({
    queryKey: tripBlockersKey(unit.id, added),
    queryFn: () => fetchTripBlockers(unit.id, added),
  });

  const start = useFormMutation({
    mutate: (body: NewTrip) => startTrip(body),
    invalidate: tripWriteKeys(tenantKey),
    onSuccess: () => {
      setDriverId("");
      setAdded([]);
    },
  });

  const openRigs = (rigs.data ?? []).filter((r) => r.effectiveTo === null);
  const ownRig = openRigs.find((r) => r.motiveVehicleId === unit.id);
  const coupled = ownRig?.members.filter((m) => m.vehicleId !== unit.id) ?? [];
  const heldBy = new Map<string, string>();
  for (const r of openRigs) {
    if (r.motiveVehicleId === unit.id) continue;
    for (const m of r.members) {
      if (m.vehicleId !== r.motiveVehicleId) heldBy.set(m.vehicleId, r.motiveFleetNumber);
    }
  }
  const coupledIds = new Set(coupled.map((m) => m.vehicleId));
  const fleetOf = new Map((vehicles.data ?? []).map((v) => [v.id, v.fleetNumber]));
  const offered = (rigs.data ? (vehicles.data ?? []) : [])
    .filter(
      (v) =>
        v.unitKind === "TRAILER" &&
        !RETIRED.has(v.status) &&
        !coupledIds.has(v.id) &&
        !added.includes(v.id),
    )
    .sort((a, b) => byNaturalCode(a.fleetNumber, b.fleetNumber));
  const blocking = blockers.data ?? [];

  function addTrailer() {
    if (pick === "" || heldBy.has(pick)) return;
    setAdded([...added, pick]);
    setPick("");
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (driverId === "") return;
    start.submit({ motiveVehicleId: unit.id, driverUserId: driverId, addTrailers: added });
  }

  // HTML forbids nested forms and NominateControl renders one, so Start sits
  // outside the form and joins it by id.
  return (
    <>
      <form id="trip-start" className="unit-form" onSubmit={submit}>
        <DriverPicker
          id="tripDriver"
          label="Driver"
          value={driverId}
          onChange={setDriverId}
          placeholder="Choose…"
        />
        {coupled.length > 0 && (
          <p className="unit-hint">Coupled now: {coupled.map((m) => m.fleetNumber).join(", ")}</p>
        )}

        <div className="unit-form unit-form--row">
          <Field label="Add a trailer">
            <Select
              id="tripTrailer"
              value={pick}
              onChange={(e) => setPick(e.target.value)}
              options={[
                { value: "", label: "Choose…" },
                ...offered.map((v) => {
                  const holder = heldBy.get(v.id);
                  return holder !== undefined
                    ? {
                        value: v.id,
                        label: `${v.fleetNumber}, coupled to ${holder}`,
                        disabled: true,
                      }
                    : { value: v.id, label: v.fleetNumber };
                }),
              ]}
            />
          </Field>
          <Button onClick={addTrailer} disabled={pick === "" || !rigs.data}>
            Add
          </Button>
        </div>
        {vehicles.isError && (
          <>
            <p role="alert">The trailers could not be loaded.</p>
            <Button aria-label="Retry loading trailers" onClick={() => void vehicles.refetch()}>
              Retry
            </Button>
          </>
        )}
        {rigs.isError && (
          <>
            <p role="alert">The rigs could not be loaded. Trailers show once they load.</p>
            <Button aria-label="Retry loading rigs" onClick={() => void rigs.refetch()}>
              Retry
            </Button>
          </>
        )}
        {rigs.isPending && <p className="unit-hint">Trailers show once the rigs load.</p>}
        {added.length > 0 && (
          <ul className="unit-rows" aria-label="Trailers to add">
            {added.map((id) => (
              <li key={id}>
                <span>{fleetOf.get(id) ?? id}</span>{" "}
                <Button variant="ghost" onClick={() => setAdded(added.filter((a) => a !== id))}>
                  Remove {fleetOf.get(id) ?? "trailer"}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </form>

      {blocking.length > 0 && (
        <>
          <p>These inspections are due and must be done before the trip starts:</p>
          <ul className="unit-rows" aria-label="Due inspections">
            {blocking.map((b) => (
              <li key={b.taskId}>
                <span>
                  {b.fleetNumber}, due {asDate(b.dueAt)}
                </span>
                <NominateControl
                  taskId={b.taskId}
                  unitId={b.vehicleId}
                  label={`Driver for ${b.fleetNumber}`}
                />
              </li>
            ))}
          </ul>
        </>
      )}
      {blockers.isPending && <p className="unit-hint">Checking due inspections…</p>}
      {blockers.isError && (
        <>
          <p role="alert">{refusalMessage(blockers.error, CHECK_WORDING)}</p>
          <Button
            aria-label="Retry checking due inspections"
            onClick={() => void blockers.refetch()}
          >
            Retry
          </Button>
        </>
      )}

      <Button
        variant="primary"
        type="submit"
        form="trip-start"
        disabled={driverId === "" || !blockers.isSuccess || blocking.length > 0 || start.isPending}
      >
        {start.isPending ? "Starting…" : "Start trip"}
      </Button>
      {start.error !== null && <p role="alert">{refusalMessage(start.error, TRIP_WORDING)}</p>}
    </>
  );
}
