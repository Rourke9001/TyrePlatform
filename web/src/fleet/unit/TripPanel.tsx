import { useQuery, type QueryKey } from "@tanstack/react-query";
import { useRef, useState, type FormEvent } from "react";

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
  type TripBlocker,
  type TripUnit,
} from "../../api/trips";
import type { Unit } from "../../api/units";
import type { Vehicle } from "../../api/vehicles";
import { useCan } from "../../auth/actorContext";
import { useTenantDate, useTenantInstant } from "../../time/tenantTime";
import { AndList } from "../../ui/AndList";
import { Button } from "../../ui/Button";
import { CannotBeUndone } from "../../ui/CannotBeUndone";
import { Card } from "../../ui/Card";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { Field } from "../../ui/Field";
import { Select } from "../../ui/Select";
import { Whole } from "../../ui/Whole";
import { RefusalAlert } from "../RefusalAlert";
import { useFormMutation } from "../useFormMutation";
import { DriverPicker } from "./DriverPicker";
import { NominateControl } from "./NominateControl";
import { byNaturalCode } from "../../format/naturalOrder";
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
import { isRetired } from "./vocabulary";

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
          <OnTrip key={trip.data.trip.id} trip={trip.data.trip} />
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
  const due = useQuery({
    queryKey: tripBlockersKey(motive.vehicleId, []),
    queryFn: () => fetchTripBlockers(motive.vehicleId, []),
  });
  return (
    <p aria-live="polite">
      {due.isPending &&
        (due.fetchStatus === "paused" ? CHECK_FAILED : "Checking for due inspections…")}
      {due.isError && refusalMessage(due.error, CHECK_WORDING)}
      {due.isSuccess && <WaitsFor motive={motive} due={due.data} />}
    </p>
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
  const rigs = useQuery({ queryKey: rigsKey(tenantKey), queryFn: fetchRigs });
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
        !isRetired(v.status) &&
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
      {blockers.isPending &&
        (blockers.fetchStatus === "paused" ? (
          <p role="alert">{CHECK_FAILED}</p>
        ) : (
          <p className="unit-hint">Checking due inspections…</p>
        ))}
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
