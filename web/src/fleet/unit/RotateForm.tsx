import { useQueries, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useRef, useState } from "react";

import { answerOf } from "../../api/answerOf";
import type { Rig } from "../../api/combinations";
import { getDevTenantId } from "../../api/devTenant";
import { refusalMessage, type RefusalWording } from "../../api/refusal";
import {
  fetchUnit,
  type OpenFitment,
  rotateTyres,
  type Rotation,
  type RotationMove,
  type Unit,
  type UnitPosition,
} from "../../api/units";
import { useFailures } from "../../api/useFailure";
import { Load, Shown } from "../../office/Load";
import { theRigs, unitsPlace } from "../../office/reads";
import { inAnotherDepot, loading } from "../../office/words";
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
const ALREADY_THERE = "The tyres already stand where you want them. This press sent nothing.";
const chooseAnotherUnit = (positionCode: string) => `Choose another unit for ${positionCode}.`;
const tyreHasLeft = (at: string, picked: string, now: string | undefined) =>
  now === undefined
    ? `${picked} is no longer at ${at}. Take the tick away at ${at} and choose the targets again.`
    : `The tyre at ${at} is now ${now}, and you picked ${picked}. Take the tick away, pick ${at} again, enter the tread of ${now} and choose the targets again.`;

interface Picked {
  tyre: OpenFitment;
  unit?: Unit;
  target: string;
  tread: string;
}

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
  const client = useQueryClient();
  const button = useRef<HTMLButtonElement>(null);

  const [picks, setPicks] = useState<ReadonlyMap<string, Picked>>(new Map());
  const [odometers, setOdometers] = useState<Record<string, string>>({});
  const [day, setDay] = useState("");
  const [why, setWhy] = useState("");
  const [refusal, setRefusal] = useState({ says: "" });
  const setRefused = (says: string) => setRefusal({ says });
  const refused = refusal.says;
  const refusedLine = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    refusedLine.current?.scrollIntoView({ block: "nearest" });
  }, [refusal]);
  const focusInvalid = useFocusInvalid();
  const today = useTenantToday();

  const others = (rig?.members ?? []).filter((m) => m.vehicleId !== unit.id);
  const reads = useQueries({
    queries: others.map((m) => ({
      queryKey: unitKey(m.vehicleId),
      queryFn: () => fetchUnit(m.vehicleId),
    })),
  });
  const failures = useFailures(reads);
  const elsewhere = others.filter((_, index) => {
    const failure = failures[index];
    return failure !== null && answerOf(failure) === "missing";
  });
  const isElsewhere = (unitId: string) => elsewhere.some((m) => m.vehicleId === unitId);
  const loaded = new Map([
    [unit.id, unit],
    ...reads.flatMap(({ data }) =>
      data === undefined || isElsewhere(data.id) ? [] : [[data.id, data] as const],
    ),
  ]);
  const rigUnits =
    rig === undefined ? [unit] : rig.members.flatMap((m) => loaded.get(m.vehicleId) ?? []);
  const stillLoading = others.filter(
    (_, index) => reads[index].data === undefined && failures[index] === null,
  );

  const invalidate = fitmentRefreshKeys(
    tenantKey,
    rigUnits.map((u) => u.id),
  );
  const rotate = useFormMutation({
    mutate: (vars: Rotation) => rotateTyres(unit.id, vars),
    invalidate,
    onError: () => {
      for (const queryKey of invalidate) void client.invalidateQueries({ queryKey });
    },
    onSuccess: () => {
      setPicks(new Map());
      setOdometers({});
      setDay("");
      setWhy("");
    },
  });

  const rows = unit.positions
    .filter((p) => p.fitment !== null || picks.has(p.id))
    .map((p) => ({ p, pick: picks.get(p.id) }));
  const chosen = rows.flatMap(({ p, pick }) =>
    pick === undefined ? [] : [{ ...pick, position: p, unit: pick.unit ?? unit }],
  );

  const vacated = new Set(chosen.map(({ position }) => pairKey(unit.id, position.id)));

  function targetsFor(unitId: string): UnitPosition[] {
    const destination = rigUnits.find((u) => u.id === unitId);
    return (destination?.positions ?? []).filter(
      (p) => p.fitment === null || vacated.has(pairKey(unitId, p.id)),
    );
  }

  function put(positionId: string, pick: Picked) {
    setPicks(new Map(picks).set(positionId, pick));
  }

  function untick(positionId: string) {
    const comesHere = (pick: Picked) =>
      pick.target === positionId && (pick.unit ?? unit).id === unit.id;
    const left = [...picks].filter(([from]) => from !== positionId);
    setPicks(
      new Map(left.map(([from, pick]) => [from, comesHere(pick) ? { ...pick, target: "" } : pick])),
    );
  }

  const tyreAt = (unitId: string, positionId: string) =>
    loaded.get(unitId)?.positions.find((p) => p.id === positionId)?.fitment;

  const involved = new Map(
    [unit, ...chosen.map((c) => c.unit)].map((u) => [u.id, loaded.get(u.id) ?? u]),
  );
  const perUnit = involved.size > 1;
  const needReadings = [...involved.values()].filter((u) => u.hasOdometer);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (chosen.length < 2) {
      setRefused(TOO_FEW);
      return;
    }
    if (chosen.every((c) => tyreAt(c.unit.id, c.target)?.tyreId === c.tyre.tyreId)) {
      setRefused(ALREADY_THERE);
      return;
    }
    const moves: RotationMove[] = [];
    for (const { position, tyre, unit: destination, target, tread } of chosen) {
      if (position.fitment?.tyreId !== tyre.tyreId) {
        setRefused(tyreHasLeft(position.code, tyre.displayCode, position.fitment?.displayCode));
        return;
      }
      const unitHasLeft = !rigUnits.some((u) => u.id === destination.id);
      if (isElsewhere(destination.id) || (unitHasLeft && target === "")) {
        setRefused(chooseAnotherUnit(position.code));
        return;
      }
      if (target === "" || tread.trim() === "") {
        setRefused(INCOMPLETE);
        return;
      }
      const move: RotationMove = {
        tyreId: tyre.tyreId,
        toPositionId: target,
        treadMm: tread.trim(),
      };
      if (destination.id !== unit.id) move.toVehicleId = destination.id;
      moves.push(move);
    }
    if (chosen.some((c) => treadMisshapen(c.tread))) {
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
      {others.map((m, index) =>
        isElsewhere(m.vehicleId) ? null : (
          <Shown
            key={m.vehicleId}
            of={{ what: m.fleetNumber, list: unitsPlace, queryKey: unitKey(m.vehicleId) }}
            read={reads[index]}
            beside
            quietWhileLoading
          >
            {() => null}
          </Shown>
        ),
      )}
      <form className="unit-form" onSubmit={submit}>
        <ul className="unit-rows">
          {rows.map(({ p, pick }) => (
            <li key={p.id}>
              <Checkbox
                className="unit-rotate-pick"
                label={`Rotate ${p.code}`}
                checked={pick !== undefined}
                onChange={() => {
                  if (pick !== undefined) untick(p.id);
                  else if (p.fitment !== null)
                    put(p.id, { tyre: p.fitment, target: "", tread: "" });
                  if (p.fitment === null) button.current?.focus();
                }}
              />

              {pick !== undefined && (
                <>
                  {rigsLoading !== null && <p className="unit-hint">{rigsLoading}</p>}
                  {(rig !== undefined || pick.unit !== undefined) && (
                    <Field label={`Unit for ${p.code}`}>
                      <Select
                        id={`rotate-unit-${p.id}`}
                        value={(pick.unit ?? unit).id}
                        onChange={(e) =>
                          put(p.id, { ...pick, unit: loaded.get(e.target.value), target: "" })
                        }
                        options={[
                          ...rigUnits.map((u) => ({ value: u.id, label: u.fleetNumber })),
                          ...stillLoading.map((m) => ({
                            value: m.vehicleId,
                            label: loading(m.fleetNumber),
                            disabled: true,
                          })),
                          ...elsewhere.map((m) => ({
                            value: m.vehicleId,
                            label: inAnotherDepot(m.fleetNumber),
                            disabled: true,
                          })),
                        ]}
                      />
                    </Field>
                  )}
                  <Field label={`Target for ${p.code}`}>
                    <Select
                      id={`rotate-target-${p.id}`}
                      value={pick.target}
                      onChange={(e) => put(p.id, { ...pick, target: e.target.value })}
                      options={[
                        { value: "", label: "Choose…" },
                        ...targetsFor((pick.unit ?? unit).id).map((target) => ({
                          value: target.id,
                          label: target.code,
                        })),
                      ]}
                    />
                  </Field>
                  <Field
                    label={`Tread for ${p.code}`}
                    error={treadMisshapen(pick.tread) ? TREAD_SHAPE_ERROR : undefined}
                  >
                    <TextInput
                      id={`rotate-tread-${p.id}`}
                      className="unit-rotate-tread"
                      inputMode="decimal"
                      mono
                      value={pick.tread}
                      onChange={(e) => put(p.id, { ...pick, tread: e.target.value })}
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

        <Button ref={button} variant="primary" type="submit" disabled={rotate.isPending}>
          {rotate.isPending ? "Rotating…" : "Rotate"}
        </Button>
      </form>

      {rotate.isSuccess && refused === "" && <p role="status">The rotation was applied.</p>}
      {refused !== "" && (
        <p role="alert" ref={refusedLine}>
          {refused}
        </p>
      )}
      {refused === "" && rotate.error !== null && (
        <p role="alert">{refusalMessage(rotate.error, ROTATE_WORDING)}</p>
      )}
    </>
  );
}
