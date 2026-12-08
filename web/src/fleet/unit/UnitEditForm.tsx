import { useQuery } from "@tanstack/react-query";
import { type FormEvent, useRef, useState } from "react";

import { getDevTenantId } from "../../api/devTenant";
import { refusalMessage } from "../../api/refusal";
import {
  fetchDepots,
  fetchOperatingGroups,
  type OperatingGroup,
  patchUnit,
  type Unit,
  type UnitPatch,
} from "../../api/units";
import { Banner } from "../../ui/Banner";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { Field } from "../../ui/Field";
import { Select } from "../../ui/Select";
import { TextInput } from "../../ui/TextInput";
import { useFormMutation } from "../useFormMutation";
import { depotsKey, operatingGroupsKey, unitKey, vehiclesKey } from "./queryKeys";
import { operatingGroupChoices } from "./unit.view";

const EDIT_WORDING = {
  speakable: ["fleet_number_taken"],
  forbidden: "You do not have permission to edit this unit.",
  fallback: "The unit could not be saved. Try again, or call support if it keeps happening.",
};

const NOTHING_CHANGED = "Nothing has changed, so nothing was saved.";
const BLANK_KEPT =
  "A blank field is left unchanged: registration, description, body type and unit descriptor are edited here, never emptied.";

// The five text columns hold three states server-side, and this form
// reaches two: a blank is absence, not a clear (patchUnit, api/units.ts),
// so a blanked field is not sent. The two nullable ids are the opposite:
// "" clears them.
function changedText(current: string, loaded: string | null): string | undefined {
  const trimmed = current.trim();
  if (trimmed === "" || trimmed === (loaded ?? "")) return undefined;
  return trimmed;
}

function sameTags(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((tag, i) => tag === b[i]);
}

// The snapshot after a save is what was sent, folded into what was loaded,
// deliberately not the response's whole unit: a field this form did not
// send could enter the snapshot without ever reaching the screen.
function withSaved(loaded: Unit, sent: UnitPatch, groups: OperatingGroup[]): Unit {
  const next = { ...loaded };
  if (sent.fleetNumber !== undefined) next.fleetNumber = sent.fleetNumber;
  if (sent.registration !== undefined) next.registration = sent.registration;
  if (sent.description !== undefined) next.description = sent.description;
  if (sent.bodyType !== undefined) next.bodyType = sent.bodyType;
  if (sent.unitDescriptor !== undefined) next.unitDescriptor = sent.unitDescriptor;
  // "" on a nullable id is the clear, not a value (patchUnit's comment in
  // api/units.ts), so the snapshot holds the NULL the next read will.
  if (sent.homeDepotId !== undefined) {
    next.homeDepotId = sent.homeDepotId === "" ? null : sent.homeDepotId;
  }
  if (sent.operatingGroupId !== undefined) {
    const id = sent.operatingGroupId === "" ? null : sent.operatingGroupId;
    next.operatingGroupId = id;
    next.operatingGroupName = groups.find((g) => g.id === id)?.name ?? null;
  }
  if (sent.tags !== undefined) next.tags = sent.tags;
  return next;
}

// FR-VEH-041's descriptive edit (D5). The axle layout is not a field and has
// no PATCH path at all: the API's refusal is what protects it, and this only
// shows what the unit is so nobody looks for the control (TYRE-94).
export function UnitEditForm({ unit }: { unit: Unit }) {
  const tenantKey = getDevTenantId() ?? "default";
  const depots = useQuery({ queryKey: depotsKey(tenantKey), queryFn: () => fetchDepots() });
  const groups = useQuery({
    queryKey: operatingGroupsKey(tenantKey),
    queryFn: () => fetchOperatingGroups(),
  });

  // What the fields were last known to hold server-side, until the unit
  // read refetches; the diff must be against what the person editing was
  // shown, or a refetch carrying someone else's change reverts them on
  // save (FR-VEH-041, D5).
  const seed = useRef(unit);
  const sentPatch = useRef<UnitPatch | null>(null);

  const [fleetNumber, setFleetNumber] = useState(unit.fleetNumber);
  const [registration, setRegistration] = useState(unit.registration ?? "");
  const [description, setDescription] = useState(unit.description ?? "");
  const [bodyType, setBodyType] = useState(unit.bodyType ?? "");
  const [unitDescriptor, setUnitDescriptor] = useState(unit.unitDescriptor ?? "");
  const [homeDepotId, setHomeDepotId] = useState(unit.homeDepotId ?? "");
  const [operatingGroupId, setOperatingGroupId] = useState(unit.operatingGroupId ?? "");
  // The group last known server-side, for the options: render never reads
  // seed.current (react-hooks/refs), so a save moves this beside it.
  const [held, setHeld] = useState({ id: unit.operatingGroupId, name: unit.operatingGroupName });
  const [tags, setTags] = useState(unit.tags.join(", "));
  // Two slots, not one: "nothing was saved" is a refusal and belongs in an
  // alert, while "your blank was left alone" is something to know about a
  // save that may well have happened (NFR-USE-005/010).
  const [refusal, setRefusal] = useState("");
  const [advisory, setAdvisory] = useState("");

  const save = useFormMutation({
    // Recorded here rather than at submit: useFormMutation drops a second
    // submit while one is in flight (rule 3: a write is an event), and only
    // a body that was actually sent may advance the snapshot.
    mutate: (body: UnitPatch) => {
      sentPatch.current = body;
      return patchUnit(unit.id, body);
    },
    invalidate: [unitKey(unit.id), vehiclesKey(tenantKey)],
    onSuccess: () => {
      if (sentPatch.current !== null) {
        seed.current = withSaved(seed.current, sentPatch.current, groups.data ?? []);
        setHeld({ id: seed.current.operatingGroupId, name: seed.current.operatingGroupName });
      }
      sentPatch.current = null;
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const body: UnitPatch = {};

    const loaded = seed.current;

    const nextRegistration = changedText(registration, loaded.registration);
    if (nextRegistration !== undefined) body.registration = nextRegistration;
    const nextDescription = changedText(description, loaded.description);
    if (nextDescription !== undefined) body.description = nextDescription;
    const nextBodyType = changedText(bodyType, loaded.bodyType);
    if (nextBodyType !== undefined) body.bodyType = nextBodyType;
    const nextDescriptor = changedText(unitDescriptor, loaded.unitDescriptor);
    if (nextDescriptor !== undefined) body.unitDescriptor = nextDescriptor;

    const blanked = [
      [registration, loaded.registration],
      [description, loaded.description],
      [bodyType, loaded.bodyType],
      [unitDescriptor, loaded.unitDescriptor],
    ].some(([current, was]) => (current ?? "").trim() === "" && (was ?? "") !== "");

    // fleet_number is NOT NULL (000001), so a blank is a request the column
    // cannot hold, not "no change"; `required` and patchUnit's validate()
    // (ADR-0013 decision 5) both own the rule.
    const trimmedFleet = fleetNumber.trim();
    if (trimmedFleet !== "" && trimmedFleet !== loaded.fleetNumber) {
      body.fleetNumber = trimmedFleet;
    }

    if (homeDepotId !== (loaded.homeDepotId ?? "")) body.homeDepotId = homeDepotId;
    if (operatingGroupId !== (loaded.operatingGroupId ?? "")) {
      body.operatingGroupId = operatingGroupId;
    }

    const nextTags = tags
      .split(",")
      .map((t) => t.trim())
      .filter((t) => t !== "");
    if (!sameTags(nextTags, loaded.tags)) body.tags = nextTags;

    setAdvisory(blanked ? BLANK_KEPT : "");
    if (Object.keys(body).length === 0) {
      setRefusal(NOTHING_CHANGED);
      return;
    }
    setRefusal("");
    save.submit(body);
  }

  // Not rendered while the read is pending: whether the tenant has a group
  // is not known yet (FR-VEH-040, B24).
  const groupChoices = groups.isSuccess
    ? operatingGroupChoices(groups.data, held.id, held.name)
    : null;

  return (
    <Card title="Details" padding="md">
      <p className="unit-edit-layout">
        Axle layout: <strong>{unit.configurationName}</strong>
        {unit.hasHistory && (
          <span className="unit-edit-note">
            The axle layout and the unit kind are locked: this unit has fitments or inspections.
            Every field below can still change.
          </span>
        )}
      </p>

      <form className="unit-form" onSubmit={submit}>
        <Field label="Fleet number">
          <TextInput
            id="unit-fleet-number"
            mono
            value={fleetNumber}
            onChange={(e) => setFleetNumber(e.target.value)}
            required
          />
        </Field>

        <Field label="Registration">
          <TextInput
            id="unit-registration"
            mono
            value={registration}
            onChange={(e) => setRegistration(e.target.value)}
          />
        </Field>

        <Field label="Description">
          <TextInput
            id="unit-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </Field>

        <Field label="Body type">
          <TextInput
            id="unit-body-type"
            value={bodyType}
            onChange={(e) => setBodyType(e.target.value)}
          />
        </Field>

        <Field label="Unit descriptor">
          <TextInput
            id="unit-descriptor"
            value={unitDescriptor}
            onChange={(e) => setUnitDescriptor(e.target.value)}
          />
        </Field>

        {depots.isError ? (
          <Banner
            tone="critical"
            title={<h3 className="unit-banner-heading">Depots didn&apos;t load</h3>}
            action={
              <Button variant="primary" onClick={() => void depots.refetch()}>
                Retry
              </Button>
            }
          >
            <p className="unit-banner-body">
              The server could not be reached. Check your connection, then retry.
            </p>
          </Banner>
        ) : (
          <Field label="Home depot">
            {/* None stays selectable while the list loads: "" is how the API
                clears the id, not a placeholder standing in for one
                (patchUnit's comment in api/units.ts). The pending option is
                disabled, so its value is never sent. */}
            <Select
              id="unit-home-depot"
              value={homeDepotId}
              onChange={(e) => setHomeDepotId(e.target.value)}
              options={[
                { value: "", label: "None" },
                ...(depots.isPending
                  ? [{ value: "Loading…", label: "Loading…", disabled: true }]
                  : []),
                ...(depots.data ?? []).map((d) => ({ value: d.id, label: d.name })),
              ]}
            />
          </Field>
        )}

        {groups.isError ? (
          <Banner
            tone="critical"
            title={<h3 className="unit-banner-heading">Operating groups didn&apos;t load</h3>}
            action={
              <Button
                variant="primary"
                aria-label="Retry the operating groups"
                onClick={() => void groups.refetch()}
              >
                Retry
              </Button>
            }
          >
            <p className="unit-banner-body">
              The server could not be reached. Check your connection, then retry.
            </p>
          </Banner>
        ) : (
          groupChoices !== null && (
            <Field label="Operating group">
              <Select
                id="unit-operating-group"
                value={operatingGroupId}
                onChange={(e) => setOperatingGroupId(e.target.value)}
                options={groupChoices}
              />
            </Field>
          )
        )}

        {/* One field, comma separated: app.vehicle_tag holds a replacement
            list per unit (FR-VEH-041, U6), so this posts the whole list and
            an empty one clears it. */}
        <Field label="Tags">
          <TextInput id="unit-tags" value={tags} onChange={(e) => setTags(e.target.value)} />
        </Field>

        <Button variant="primary" type="submit" disabled={save.isPending}>
          {save.isPending ? "Saving…" : "Save changes"}
        </Button>
      </form>

      {/* useFormMutation keeps isSuccess for the life of the form, so a later
          click that sends nothing must not leave "The unit was saved"
          standing beside the sentence saying it was not. */}
      {save.isSuccess && refusal === "" && <p role="status">The unit was saved.</p>}
      {advisory !== "" && <p role="status">{advisory}</p>}
      {refusal !== "" && <p role="alert">{refusal}</p>}
      {save.error !== null && <p role="alert">{refusalMessage(save.error, EDIT_WORDING)}</p>}
    </Card>
  );
}
