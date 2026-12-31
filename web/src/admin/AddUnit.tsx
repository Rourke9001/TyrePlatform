import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";

import { type AxleConfiguration, createUnit, type CreatedUnit, type UnitKind } from "../api/admin";
import { refusalMessage, type RefusalWording } from "../api/refusal";
import { getDevTenantId } from "../api/devTenant";
import { type Depot, isDepotOrStore } from "../api/units";
import { useActor } from "../auth/actorContext";
import { vehiclesKey } from "../fleet/unit/queryKeys";
import { Load } from "../office/Load";
import { firstPageReads, theAxleLayouts, theDepots } from "../office/reads";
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
  return (
    <section aria-labelledby="add-unit-heading" className="adm-page tr-stack">
      <PageHeader title="Add a unit" headingId="add-unit-heading" />
      <Load of={theAxleLayouts()}>
        {(layouts) => (
          <Load of={theDepots()} beside quietWhileLoading>
            {(depots) => <AddUnitForm layouts={layouts} depots={depots} />}
          </Load>
        )}
      </Load>
    </section>
  );
}

function AddUnitForm({
  layouts,
  depots,
}: {
  layouts: AxleConfiguration[];
  depots: Depot[] | null;
}) {
  const tenantKey = getDevTenantId() ?? "default";
  const client = useQueryClient();

  const [fleetNumber, setFleetNumber] = useState("");
  const [registration, setRegistration] = useState("");
  const [unitKind, setUnitKind] = useState<UnitKind | "">("");
  const [configurationId, setConfigurationId] = useState("");
  if (configurationId === "" && layouts.length > 0) setConfigurationId(layouts[0].id);
  const actor = useActor();
  const wholeFleet = actor?.scope === "TENANT";
  const own = actor?.depots ?? [];
  const homes = (depots ?? [])
    .filter(isDepotOrStore)
    .filter((d) => wholeFleet || own.includes(d.id));
  const [homeDepotId, setHomeDepotId] = useState("");
  if (!wholeFleet && homeDepotId === "" && homes.length === 1) setHomeDepotId(homes[0].id);
  const [added, setAdded] = useState<CreatedUnit | null>(null);
  const answer = useRef<HTMLDivElement>(null);
  const waitsAt = useRef<Element | null>(null);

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

  useEffect(() => {
    const answered = create.error !== null || added !== null;
    if (!answered || document.activeElement !== waitsAt.current) return;
    answer.current?.scrollIntoView({ block: "nearest" });
  }, [create.error, added]);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (unitKind === "") return;
    waitsAt.current = document.activeElement;
    setAdded(null);
    create.mutate({
      fleetNumber,
      registration: registration === "" ? undefined : registration,
      configurationId,
      unitKind,
      homeDepotId: homeDepotId === "" ? undefined : homeDepotId,
    });
  }

  if (configurationId === "") {
    return (
      <EmptyState kind="nothing yet" icon={TruckIcon} title="No axle layouts yet">
        A unit cannot be added without one.
      </EmptyState>
    );
  }

  const noDepot = own.length === 0 || (depots !== null && homes.length === 0);
  if (!wholeFleet && noDepot && homeDepotId === "") {
    return (
      <EmptyState kind="nothing yet" icon={TruckIcon} title="You have no depot yet">
        Ask an organisation administrator for one. Units are added to a depot.
      </EmptyState>
    );
  }

  return (
    <>
      <Card>
        <form className="tr-stack" onSubmit={submit} onChange={() => (waitsAt.current = null)}>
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
              value={configurationId}
              onChange={(e) => setConfigurationId(e.target.value)}
              required
              options={layouts.map((c) => ({
                value: c.id,
                label: `${c.name} (${c.code} v${String(c.version)})`,
              }))}
            />
          </Field>

          <Load of={theDepots()}>
            {() => (
              <Field label="Home depot">
                <Select
                  id="homeDepotId"
                  value={homeDepotId}
                  onChange={(e) => setHomeDepotId(e.target.value)}
                  required={!wholeFleet}
                  options={[
                    { value: "", label: wholeFleet ? "None" : "Choose…" },
                    ...homes.map((d) => ({ value: d.id, label: d.name })),
                  ]}
                />
              </Field>
            )}
          </Load>

          <div>
            <Button
              variant="primary"
              type="submit"
              loading={create.isPending}
              disabled={depots === null}
            >
              {create.isPending ? "Adding…" : "Add unit"}
            </Button>
          </div>
        </form>
      </Card>
      <div ref={answer} className="adm-answer">
        {create.isError && (
          <Banner tone="critical" title={refusalMessage(create.error, CREATE_WORDING)} />
        )}
        <p role="status">{added && `${added.fleetNumber} was added.`}</p>
      </div>
    </>
  );
}
