import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import { createUnit, type CreatedUnit, type UnitKind } from "../api/admin";
import { refusalMessage, type RefusalWording } from "../api/refusal";
import { getDevTenantId } from "../api/devTenant";
import { vehiclesKey } from "../fleet/unit/queryKeys";
import { Load } from "../office/Load";
import { firstPageReads, theAxleLayouts } from "../office/reads";
import { Banner } from "../ui/Banner";
import { Button } from "../ui/Button";
import { Card } from "../ui/Card";
import { EmptyState } from "../ui/EmptyState";
import { Field } from "../ui/Field";
import { TruckIcon } from "../ui/icons/Truck";
import { PageHeader } from "../ui/PageHeader";
import { Select } from "../ui/Select";
import { TextInput } from "../ui/TextInput";
import "./admin.css";

const KINDS: { value: UnitKind; label: string }[] = [
  { value: "HORSE", label: "Horse" },
  { value: "TRAILER", label: "Trailer" },
  { value: "RIGID", label: "Rigid" },
  { value: "LIGHT", label: "Light vehicle" },
];

const CREATE_WORDING: RefusalWording = {
  speakable: ["fleet_number_taken"],
  forbidden: "You do not have permission to add a unit.",
  fallback: "The unit could not be added. Try again, or call support if it keeps happening.",
};

export function AddUnit() {
  const tenantKey = getDevTenantId() ?? "default";
  const client = useQueryClient();

  const [fleetNumber, setFleetNumber] = useState("");
  const [registration, setRegistration] = useState("");
  const [unitKind, setUnitKind] = useState<UnitKind | "">("");
  const [configurationId, setConfigurationId] = useState("");
  const [added, setAdded] = useState<CreatedUnit | null>(null);

  const create = useMutation({
    mutationFn: createUnit,
    networkMode: "always",
    onSuccess: (unit) => {
      setAdded(unit);
      setFleetNumber("");
      setRegistration("");
      for (const queryKey of firstPageReads()) void client.invalidateQueries({ queryKey });
      return client.invalidateQueries({ queryKey: vehiclesKey(tenantKey) });
    },
  });

  function submit(e: FormEvent, layout: string) {
    e.preventDefault();
    if (unitKind === "") return;
    setAdded(null);
    create.mutate({
      fleetNumber,
      registration: registration === "" ? undefined : registration,
      configurationId: layout,
      unitKind,
    });
  }

  return (
    <section aria-labelledby="add-unit-heading" className="adm-page tr-stack">
      <PageHeader title="Add a unit" headingId="add-unit-heading" />

      <Load of={theAxleLayouts()}>
        {(layouts) => {
          if (layouts.length === 0) {
            return (
              <EmptyState kind="nothing yet" icon={TruckIcon} title="No axle layouts yet">
                A unit cannot be added without one.
              </EmptyState>
            );
          }
          const layout = layouts.find((c) => c.id === configurationId) ?? layouts[0];
          return (
            <Card>
              <form className="tr-stack" onSubmit={(e) => submit(e, layout.id)}>
                <Field label="Fleet number">
                  <TextInput
                    id="fleetNumber"
                    mono
                    value={fleetNumber}
                    onChange={(e) => setFleetNumber(e.target.value)}
                    required
                  />
                </Field>

                <Field label="Registration">
                  <TextInput
                    id="registration"
                    mono
                    value={registration}
                    onChange={(e) => setRegistration(e.target.value)}
                  />
                </Field>

                <Field label="Unit kind">
                  <Select
                    id="unitKind"
                    value={unitKind}
                    onChange={(e) => setUnitKind(e.target.value as UnitKind)}
                    required
                    options={[{ value: "", label: "Choose…" }, ...KINDS]}
                  />
                </Field>

                <Field label="Axle configuration">
                  <Select
                    id="configurationId"
                    value={layout.id}
                    onChange={(e) => setConfigurationId(e.target.value)}
                    required
                    options={layouts.map((c) => ({
                      value: c.id,
                      label: `${c.name} (${c.code} v${String(c.version)})`,
                    }))}
                  />
                </Field>

                <div>
                  <Button variant="primary" type="submit" disabled={create.isPending}>
                    {create.isPending ? "Adding…" : "Add unit"}
                  </Button>
                </div>
              </form>
            </Card>
          );
        }}
      </Load>

      {create.isError && (
        <Banner tone="critical" title={refusalMessage(create.error, CREATE_WORDING)} />
      )}
      {added && <p role="status">{added.fleetNumber} was added.</p>}
    </section>
  );
}
