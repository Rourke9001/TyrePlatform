import { useState } from "react";

import { fetchUnitCondition, type UnitCondition } from "@web/api/inspections";
import { fetchUnitTrip, type UnitTrip } from "@web/api/trips";
import {
  fetchUnit,
  type OpenFitment,
  type Unit,
  type UnitPosition,
} from "@web/api/units";
import { useCan } from "@web/auth/actorContext";
import { removalReasonLabel } from "@web/domain/vocabulary";
import { isEarlierDay } from "@web/fleet/occurredOn";
import { positionStates } from "@web/fleet/unit/condition.view";
import {
  unitConditionKey,
  unitKey,
  unitTripKey,
} from "@web/fleet/unit/queryKeys";
import { useTenantToday } from "@web/time/tenantTime";
import type { Condition } from "@web/ui/condition";
import { Field } from "@web/ui/Field";
import { Select } from "@web/ui/Select";
import { TextInput } from "@web/ui/TextInput";
import { useUnitLabels } from "@web/units/units";
import { Load, Save, type Loadable } from "../office";
import { endTrip } from "./jobs/endTrip";
import { NOTHING_TYPED, takeOff, type TakeOffTyped } from "./jobs/takeOff";

const truckOf = (id: string): Loadable<Unit> => ({
  what: "this truck",
  queryKey: unitKey(id),
  queryFn: () => fetchUnit(id),
});

// Not asked again when the window comes back: the server reads the whole
// fleet's latest inspections to answer it (U41).
const conditionOf = (id: string): Loadable<UnitCondition> => ({
  what: "its condition",
  queryKey: unitConditionKey(id),
  queryFn: () => fetchUnitCondition(id),
  refetchOnWindowFocus: false,
});

const tripOf = (id: string): Loadable<UnitTrip> => ({
  what: "its trip",
  queryKey: unitTripKey(id),
  queryFn: () => fetchUnitTrip(id),
});

export function TruckPage({ id }: { id: string }) {
  return <Load of={truckOf(id)}>{(truck) => <Truck truck={truck} />}</Load>;
}

function Truck({ truck }: { truck: Unit }) {
  const canAssign = useCan("ManageAssignments");
  const [picked, setPicked] = useState<string | null>(null);
  const position = truck.positions.find((p) => p.id === picked);
  return (
    <>
      <h1>{truck.fleetNumber}</h1>
      <Load of={conditionOf(truck.id)} beside>
        {(condition) => (
          <Wheels
            truck={truck}
            condition={condition}
            picked={picked}
            onPick={setPicked}
          />
        )}
      </Load>
      {position === undefined ? null : (
        <Place truck={truck} position={position} />
      )}
      <Load of={tripOf(truck.id)}>
        {({ trip }) =>
          trip === null ? (
            <p>No trip is open on this truck.</p>
          ) : (
            <section aria-label="Trip">
              <p>{`${trip.driver.displayName} is on this truck.`}</p>
              {canAssign ? (
                <Save of={endTrip} draft={trip} button="End trip" quiet />
              ) : null}
            </section>
          )
        }
      </Load>
    </>
  );
}

const CONDITION: Record<Condition, string> = {
  limit: "urgent",
  near: "watch",
  ok: "OK",
  unread: "not read",
  nospare: "no spare",
};

function Wheels({
  truck,
  condition,
  picked,
  onPick,
}: {
  truck: Unit;
  condition: UnitCondition | null;
  picked: string | null;
  onPick: (id: string) => void;
}) {
  const states = condition === null ? null : positionStates(truck, condition);
  return (
    <div role="group" aria-label="Wheels">
      {truck.positions.map((p) => {
        const state = states?.get(p.id)?.condition ?? null;
        return (
          <button
            key={p.id}
            type="button"
            aria-pressed={p.id === picked}
            onClick={() => onPick(p.id)}
          >
            {[
              p.code,
              p.fitment?.displayCode ?? "empty",
              ...(state ? [CONDITION[state]] : []),
            ].join(", ")}
          </button>
        );
      })}
    </div>
  );
}

function Place({ truck, position }: { truck: Unit; position: UnitPosition }) {
  const canManage = useCan("ManageAssets");
  const { code, fitment } = position;
  return (
    <section aria-label={`Position ${code}`}>
      {fitment === null ? (
        <p>No tyre is fitted here.</p>
      ) : (
        <p>{`Tyre ${fitment.displayCode}`}</p>
      )}
      {fitment !== null && canManage ? (
        // Keyed by the fitting, so readings typed for one tyre never close
        // another's (D7).
        <TakeOff
          key={fitment.fitmentId}
          truck={truck}
          position={code}
          tyre={fitment}
        />
      ) : null}
    </section>
  );
}

function TakeOff({
  truck,
  position,
  tyre,
}: {
  truck: Unit;
  position: string;
  tyre: OpenFitment;
}) {
  const [typed, setTyped] = useState(NOTHING_TYPED);
  const today = useTenantToday();
  const units = useUnitLabels();
  return (
    <Save
      of={takeOff({ truck, position, tyre, today, units })}
      draft={typed}
      button="Take this tyre off"
    >
      {(faultAt) => (
        <TakeOffFields
          truck={truck}
          today={today}
          typed={typed}
          onType={(part) => setTyped((before) => ({ ...before, ...part }))}
          faultAt={faultAt}
        />
      )}
    </Save>
  );
}

function TakeOffFields({
  truck,
  today,
  typed,
  onType,
  faultAt,
}: {
  truck: Unit;
  today: string;
  typed: TakeOffTyped;
  onType: (part: Partial<TakeOffTyped>) => void;
  faultAt: (field: keyof TakeOffTyped) => string | undefined;
}) {
  const why = faultAt("why");
  return (
    <>
      <Field label="Reason" error={faultAt("reason")}>
        <Select
          value={typed.reason}
          onChange={(e) => onType({ reason: e.target.value })}
          options={[
            { value: "", label: "Choose…" },
            ...truck.removalReasons.map((r) => ({
              value: r,
              label: removalReasonLabel(r, truck.removalReasonLabels),
            })),
          ]}
        />
      </Field>
      <Field label="Tread (mm)" error={faultAt("tread")}>
        <TextInput
          inputMode="decimal"
          mono
          value={typed.tread}
          onChange={(e) => onType({ tread: e.target.value })}
        />
      </Field>
      {truck.hasOdometer ? (
        <Field label="Odometer" error={faultAt("odometer")}>
          <TextInput
            inputMode="numeric"
            mono
            value={typed.odometer}
            onChange={(e) => onType({ odometer: e.target.value })}
          />
        </Field>
      ) : null}
      <Field
        label="Occurred on"
        hint="Leave empty for today."
        error={faultAt("day")}
      >
        <TextInput
          type="date"
          max={today}
          value={typed.day}
          onChange={(e) => onType({ day: e.target.value })}
        />
      </Field>
      {/* Also after the server asks for it: a phone whose clock is behind reads
          the server's yesterday as today (TYRE-240). */}
      {isEarlierDay(typed.day, today) ||
      typed.why !== "" ||
      why !== undefined ? (
        <Field label="Why it is recorded late" error={why}>
          <TextInput
            value={typed.why}
            onChange={(e) => onType({ why: e.target.value })}
          />
        </Field>
      ) : null}
    </>
  );
}
