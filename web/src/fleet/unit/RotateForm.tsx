import { useQueries } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";

import type { Rig } from "../../api/combinations";
import { getDevTenantId } from "../../api/devTenant";
import { refusalMessage, type RefusalWording } from "../../api/refusal";
import {
  fetchUnit,
  rotateTyres,
  type Rotation,
  type RotationMove,
  type Unit,
  type UnitPosition,
} from "../../api/units";
import { useFailures } from "../../api/useFailure";
import { Load, Shown } from "../../office/Load";
import { theRigs, unitsPlace } from "../../office/reads";
import { loading } from "../../office/words";
import { useTenantToday } from "../../time/tenantTime";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { Checkbox } from "../../ui/Checkbox";
import { Field } from "../../ui/Field";
import { Select } from "../../ui/Select";
import { TextInput } from "../../ui/TextInput";
import { useFocusInvalid } from "../../ui/useFocusInvalid";
import { treadMisshapen, TREAD_SHAPE_ERROR } from "../figureShapes";
import { OccurredOnFields } from "../OccurredOnFields";
import { askWhy, occurredOnBody, WHY_REQUIRED } from "../occurredOn";
import { useFormMutation } from "../useFormMutation";
import { readRequiredOdometer } from "./odometer";
import { useUnitLabels } from "../../units/units";
import { fitmentRefreshKeys, unitKey } from "./queryKeys";
import { openRigOf } from "./unit.view";

const ROTATE_WORDING: RefusalWording = {
  speakable: ["TY009", "TY012", "TY014", "TY040"],
  forbidden: "You do not have permission to rotate tyres.",
  fallback: "The rotation could not be applied. Try again, or call support if it keeps happening.",
};

const TOO_FEW =
  "Pick at least two positions: a rotation moves tyres between positions of this unit or its rig.";
const INCOMPLETE = "Every picked position needs a target and a tread reading.";

function pairKey(unitId: string, positionId: string): string {
  return `${unitId} ${positionId}`;
}

export function RotateForm({ unit }: { unit: Unit }) {
  if (unit.positions.every((p) => p.fitment === null)) {
    return (
      <Card title="Rotate" padding="md">
        <p>This unit carries no tyres to rotate.</p>
      </Card>
    );
  }
  return (
    <Card title="Rotate" padding="md">
      <div className="tr-stack">
        <Load of={theRigs()} beside quietWhileLoading>
          {(rigs, { loading: rigsLoading }) => (
            <RotateFields
              unit={unit}
              rig={openRigOf(unit.id, rigs ?? [])}
              rigsLoading={rigsLoading}
            />
          )}
        </Load>
      </div>
    </Card>
  );
}

function RotateFields({
  unit,
  rig,
  rigsLoading,
}: {
  unit: Unit;
  rig: Rig | undefined;
  rigsLoading: string | null;
}) {
  const tenantKey = getDevTenantId() ?? "default";
  const labels = useUnitLabels();
  const occupied = unit.positions.filter((p) => p.fitment !== null);

  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [destinations, setDestinations] = useState<Record<string, string>>({});
  const [targets, setTargets] = useState<Record<string, string>>({});
  const [treads, setTreads] = useState<Record<string, string>>({});
  const [odometers, setOdometers] = useState<Record<string, string>>({});
  const [day, setDay] = useState("");
  const [why, setWhy] = useState("");
  const [refused, setRefused] = useState("");
  const focusInvalid = useFocusInvalid();
  const today = useTenantToday();

  const others = (rig?.members ?? []).filter((m) => m.vehicleId !== unit.id);
  const reads = useQueries({
    queries: others.map((m) => ({
      queryKey: unitKey(m.vehicleId),
      queryFn: () => fetchUnit(m.vehicleId),
    })),
  });
  const loaded = new Map([
    [unit.id, unit],
    ...reads.flatMap(({ data }) => (data === undefined ? [] : [[data.id, data] as const])),
  ]);
  const rigUnits =
    rig === undefined ? [unit] : rig.members.flatMap((m) => loaded.get(m.vehicleId) ?? []);

  const failures = useFailures(reads);
  const stillLoading = others.filter(
    (_, index) => reads[index].data === undefined && failures[index] === null,
  );

  const rotate = useFormMutation({
    mutate: (vars: Rotation) => rotateTyres(unit.id, vars),
    invalidate: fitmentRefreshKeys(
      tenantKey,
      rigUnits.map((u) => u.id),
    ),
    onSuccess: () => {
      setPicked({});
      setDestinations({});
      setTargets({});
      setTreads({});
      setOdometers({});
      setDay("");
      setWhy("");
    },
  });

  const chosen = occupied.filter((p) => picked[p.id]);

  const treadBad = (positionId: string) => treadMisshapen(treads[positionId] ?? "");

  function destinationOf(positionId: string): string {
    return destinations[positionId] ?? unit.id;
  }

  const vacated = new Set(chosen.map((p) => pairKey(unit.id, p.id)));

  function targetsFor(unitId: string): UnitPosition[] {
    const destination = rigUnits.find((u) => u.id === unitId);
    return (destination?.positions ?? []).filter(
      (p) => p.fitment === null || vacated.has(pairKey(unitId, p.id)),
    );
  }

  function targetOf(positionId: string): string {
    const target = targets[positionId] ?? "";
    return targetsFor(destinationOf(positionId)).some((p) => p.id === target) ? target : "";
  }

  const touched = new Set([unit.id, ...chosen.map((p) => destinationOf(p.id))]);
  const involved = rigUnits.filter((u) => touched.has(u.id));
  const perUnit = involved.length > 1;
  const needReadings = involved.filter((u) => u.hasOdometer);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (chosen.length < 2) {
      setRefused(TOO_FEW);
      return;
    }
    const moves: RotationMove[] = [];
    for (const position of chosen) {
      const target = targetOf(position.id);
      const tread = (treads[position.id] ?? "").trim();
      if (target === "" || tread === "" || position.fitment === null) {
        setRefused(INCOMPLETE);
        return;
      }
      const move: RotationMove = {
        tyreId: position.fitment.tyreId,
        toPositionId: target,
        treadMm: tread,
      };
      if (destinationOf(position.id) !== unit.id) {
        move.toVehicleId = destinationOf(position.id);
      }
      moves.push(move);
    }
    if (chosen.some((p) => treadBad(p.id))) {
      setRefused("");
      focusInvalid(e.currentTarget);
      return;
    }
    const readings: Record<string, number> = {};
    for (const u of needReadings) {
      const reading = readRequiredOdometer(odometers[u.id] ?? "", labels);
      if ("refusal" in reading) {
        setRefused(reading.refusal);
        return;
      }
      readings[u.id] = reading.km;
    }
    const occurred = occurredOnBody(day, why, today);
    if ("missingReason" in occurred) {
      setRefused(WHY_REQUIRED);
      return;
    }
    const moved = { moves, ...occurred.body };
    const body: Rotation = perUnit
      ? { ...moved, odometers: needReadings.length > 0 ? readings : undefined }
      : { ...moved, odometer: readings[unit.id] };
    setRefused("");
    rotate.submit(body);
  }

  return (
    <>
      {others.map((m, index) => (
        <Shown
          key={m.vehicleId}
          of={{ what: m.fleetNumber, list: unitsPlace, queryKey: unitKey(m.vehicleId) }}
          read={reads[index]}
          beside
          quietWhileLoading
        >
          {() => null}
        </Shown>
      ))}
      <form className="unit-form" onSubmit={submit}>
        <ul className="unit-rows">
          {occupied.map((p) => (
            <li key={p.id}>
              <Checkbox
                className="unit-rotate-pick"
                label={`Rotate ${p.code}`}
                checked={picked[p.id] ?? false}
                onChange={(e) => {
                  setPicked({ ...picked, [p.id]: e.target.checked });
                  if (!e.target.checked) setTargets({ ...targets, [p.id]: "" });
                }}
              />

              {picked[p.id] && (
                <>
                  {rigsLoading !== null && <p className="unit-hint">{rigsLoading}</p>}
                  {rig !== undefined && (
                    <Field label={`Unit for ${p.code}`}>
                      <Select
                        id={`rotate-unit-${p.id}`}
                        value={destinationOf(p.id)}
                        onChange={(e) => {
                          setDestinations({ ...destinations, [p.id]: e.target.value });
                          setTargets({ ...targets, [p.id]: "" });
                        }}
                        options={[
                          ...rigUnits.map((u) => ({ value: u.id, label: u.fleetNumber })),
                          ...stillLoading.map((m) => ({
                            value: m.vehicleId,
                            label: loading(m.fleetNumber),
                            disabled: true,
                          })),
                        ]}
                      />
                    </Field>
                  )}
                  <Field label={`Target for ${p.code}`}>
                    <Select
                      id={`rotate-target-${p.id}`}
                      value={targetOf(p.id)}
                      onChange={(e) => setTargets({ ...targets, [p.id]: e.target.value })}
                      options={[
                        { value: "", label: "Choose…" },
                        ...targetsFor(destinationOf(p.id)).map((target) => ({
                          value: target.id,
                          label: target.code,
                        })),
                      ]}
                    />
                  </Field>
                  <Field
                    label={`Tread for ${p.code}`}
                    error={treadBad(p.id) ? TREAD_SHAPE_ERROR : undefined}
                  >
                    <TextInput
                      id={`rotate-tread-${p.id}`}
                      className="unit-rotate-tread"
                      inputMode="decimal"
                      mono
                      value={treads[p.id] ?? ""}
                      onChange={(e) => setTreads({ ...treads, [p.id]: e.target.value })}
                    />
                  </Field>
                </>
              )}
            </li>
          ))}
        </ul>

        {perUnit
          ? needReadings.map((u) => (
              <Field label={`Odometer for ${u.fleetNumber}`} key={u.id}>
                <TextInput
                  inputMode="numeric"
                  mono
                  value={odometers[u.id] ?? ""}
                  onChange={(e) => setOdometers({ ...odometers, [u.id]: e.target.value })}
                  required
                />
              </Field>
            ))
          : unit.hasOdometer && (
              <Field label="Odometer">
                <TextInput
                  inputMode="numeric"
                  mono
                  value={odometers[unit.id] ?? ""}
                  onChange={(e) => setOdometers({ ...odometers, [unit.id]: e.target.value })}
                  required
                />
              </Field>
            )}

        <OccurredOnFields
          idPrefix={`rotate-${unit.id}`}
          day={day}
          onDay={setDay}
          why={why}
          onWhy={setWhy}
          today={today}
          ask={askWhy(day, today, rotate.error)}
        />

        <Button variant="primary" type="submit" disabled={rotate.isPending}>
          {rotate.isPending ? "Rotating…" : "Rotate"}
        </Button>
      </form>

      {rotate.isSuccess && refused === "" && <p role="status">The rotation was applied.</p>}
      {refused !== "" && <p role="alert">{refused}</p>}
      {rotate.error !== null && <p role="alert">{refusalMessage(rotate.error, ROTATE_WORDING)}</p>}
    </>
  );
}
