import { usePrefetchQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import { createRig, type NewRig, type Rig } from "../../api/combinations";
import { getDevTenantId } from "../../api/devTenant";
import { refusalMessage, type RefusalWording } from "../../api/refusal";
import type { Vehicle } from "../../api/vehicles";
import { Load } from "../../office/Load";
import { theRigs, theUnits } from "../../office/reads";
import { Banner } from "../../ui/Banner";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { Field } from "../../ui/Field";
import { PlusIcon } from "../../ui/icons/Plus";
import { Select } from "../../ui/Select";
import { TextInput } from "../../ui/TextInput";
import { useFormMutation } from "../useFormMutation";
import { rigsKey, vehiclesKey } from "../unit/queryKeys";
import { isRetired } from "../unit/vocabulary";
import "../fleet.css";

const CREATE_WORDING: RefusalWording = {
  speakable: ["TY017", "TY012"],
  forbidden: "You do not have permission to set a rig.",
  fallback: "The rig could not be set. Retry.",
};

interface TowedRow {
  vehicleId: string;
  descriptor: string;
}

export function RigForm() {
  const tenantKey = getDevTenantId() ?? "default";
  usePrefetchQuery(theRigs());
  usePrefetchQuery(theUnits());

  const [motiveId, setMotiveId] = useState("");
  const [towed, setTowed] = useState<TowedRow[]>([]);
  const [trailerPick, setTrailerPick] = useState("");
  const [effectiveOn, setEffectiveOn] = useState("");

  const create = useFormMutation({
    mutate: (body: NewRig) => createRig(body),
    invalidate: [rigsKey(tenantKey), vehiclesKey(tenantKey)],
    onSuccess: () => {
      setMotiveId("");
      setTowed([]);
      setTrailerPick("");
      setEffectiveOn("");
    },
  });

  function fields(rigs: Rig[], units: Vehicle[]) {
    const inOpenRig = new Set(
      rigs.filter((r) => r.effectiveTo === null).flatMap((r) => r.members.map((m) => m.vehicleId)),
    );
    const free = units.filter((v) => !isRetired(v.status) && !inOpenRig.has(v.id));
    const towedIds = new Set(towed.map((t) => t.vehicleId));
    const motiveOptions = free.filter((v) => v.unitKind !== "TRAILER");
    const trailerOptions = free.filter((v) => v.unitKind === "TRAILER" && !towedIds.has(v.id));
    const motive = motiveOptions.some((v) => v.id === motiveId) ? motiveId : "";
    const trailer = trailerOptions.some((v) => v.id === trailerPick) ? trailerPick : "";

    function fleetNumberOf(vehicleId: string): string {
      return units.find((v) => v.id === vehicleId)?.fleetNumber ?? vehicleId;
    }

    function addTrailer() {
      if (trailer === "") return;
      setTowed([...towed, { vehicleId: trailer, descriptor: "" }]);
      setTrailerPick("");
    }

    function move(index: number, delta: number) {
      const target = index + delta;
      if (target < 0 || target >= towed.length) return;
      const next = [...towed];
      [next[index], next[target]] = [next[target], next[index]];
      setTowed(next);
    }

    function remove(index: number) {
      setTowed(towed.filter((_, i) => i !== index));
    }

    function submit(e: FormEvent) {
      e.preventDefault();
      if (motive === "" || towed.length === 0) return;
      const body: NewRig = {
        motiveVehicleId: motive,
        towed: towed.map((t) =>
          t.descriptor.trim() === ""
            ? { vehicleId: t.vehicleId }
            : { vehicleId: t.vehicleId, descriptor: t.descriptor.trim() },
        ),
      };
      if (effectiveOn.trim() !== "") {
        body.effectiveOn = effectiveOn;
      }
      create.submit(body);
    }

    return (
      <form className="tr-stack" onSubmit={submit}>
        <Field label="Motive unit" className="fleet-field-narrow">
          <Select
            id="rigMotive"
            value={motive}
            onChange={(e) => setMotiveId(e.target.value)}
            options={[
              { value: "", label: "Choose…" },
              ...motiveOptions.map((v) => ({ value: v.id, label: v.fleetNumber })),
            ]}
          />
        </Field>

        <p id="rig-towed-heading" className="fleet-subhead">
          Towed, in walk order
        </p>
        {towed.length > 0 && (
          <ul className="fleet-towed" aria-labelledby="rig-towed-heading">
            {towed.map((row, index) => {
              const fleetNumber = fleetNumberOf(row.vehicleId);
              const atStart = index === 0;
              const atEnd = index === towed.length - 1;
              return (
                <li key={row.vehicleId}>
                  <span className="fleet-towed__seq">{index + 1}</span>
                  <span className="fleet-towed__unit">{fleetNumber}</span>
                  <TextInput
                    aria-label={`Descriptor for ${fleetNumber}`}
                    placeholder="Descriptor"
                    value={row.descriptor}
                    onChange={(e) => {
                      const next = [...towed];
                      next[index] = { ...next[index], descriptor: e.target.value };
                      setTowed(next);
                    }}
                  />
                  <Button
                    variant="ghost"
                    aria-label={`Move ${fleetNumber} up`}
                    aria-disabled={atStart ? "true" : undefined}
                    onClick={() => move(index, -1)}
                  >
                    Up
                  </Button>
                  <Button
                    variant="ghost"
                    aria-label={`Move ${fleetNumber} down`}
                    aria-disabled={atEnd ? "true" : undefined}
                    onClick={() => move(index, 1)}
                  >
                    Down
                  </Button>
                  <Button
                    variant="ghost"
                    aria-label={`Remove ${fleetNumber}`}
                    onClick={() => remove(index)}
                  >
                    Remove
                  </Button>
                </li>
              );
            })}
          </ul>
        )}

        <div className="fleet-toolbar">
          <Field label="Trailer" className="fleet-field-narrow">
            <Select
              id="rigTrailer"
              value={trailer}
              onChange={(e) => setTrailerPick(e.target.value)}
              options={[
                { value: "", label: "Choose…" },
                ...trailerOptions.map((v) => ({ value: v.id, label: v.fleetNumber })),
              ]}
            />
          </Field>
          <Button icon={PlusIcon} onClick={addTrailer}>
            Add
          </Button>
        </div>

        <div className="fleet-field-group fleet-field-narrow">
          <Field label="Effective from">
            <TextInput
              id="rigEffectiveOn"
              type="date"
              value={effectiveOn}
              onChange={(e) => setEffectiveOn(e.target.value)}
            />
          </Field>
          <p className="fleet-hint">Leave empty for today.</p>
        </div>

        <div>
          <Button
            variant="primary"
            type="submit"
            disabled={motive === "" || towed.length === 0 || create.isPending}
          >
            {create.isPending ? "Setting…" : "Set rig"}
          </Button>
        </div>
      </form>
    );
  }

  return (
    <Load of={theRigs()} beside>
      {(rigs) =>
        rigs !== null && (
          <Card title="Set a rig">
            <div className="tr-stack">
              <Load of={theUnits()} beside>
                {(units) => units !== null && fields(rigs, units)}
              </Load>
              {create.isSuccess && create.result && (
                <p role="status">Rig set for {create.result.motiveFleetNumber}.</p>
              )}
              {create.error !== null && (
                <Banner tone="critical" title={refusalMessage(create.error, CREATE_WORDING)} />
              )}
            </div>
          </Card>
        )
      }
    </Load>
  );
}
