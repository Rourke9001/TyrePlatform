import { useQuery } from "@tanstack/react-query";
import { type FormEvent, useRef, useState } from "react";

import { getDevTenantId } from "../../api/devTenant";
import type { RefusalWording } from "../../api/refusal";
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
import { Dialog } from "../../ui/Dialog";
import { Field } from "../../ui/Field";
import { IconButton } from "../../ui/IconButton";
import { CloseIcon } from "../../ui/icons/Close";
import { KeyValue } from "../../ui/KeyValue";
import { Select } from "../../ui/Select";
import { TextInput } from "../../ui/TextInput";
import { useFocusInvalid } from "../../ui/useFocusInvalid";
import { RefusalAlert } from "../RefusalAlert";
import { useFormMutation } from "../useFormMutation";
import { depotsKey, operatingGroupsKey, unitKey, vehiclesKey } from "./queryKeys";
import { operatingGroupChoices } from "./unit.view";

const EDIT_WORDING: RefusalWording = {
  speakable: ["fleet_number_taken"],
  forbidden: "You do not have permission to edit this unit.",
  fallback: "The unit could not be saved. Try again, or call support if it keeps happening.",
};

const NOTHING_CHANGED = "Nothing has changed, so nothing was saved.";

type ClearableText = "registration" | "description" | "bodyType" | "unitDescriptor";

interface RemovedText {
  label: string;
  value: string;
}

function sameTags(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((tag, i) => tag === b[i]);
}

function withSaved(loaded: Unit, sent: UnitPatch, groups: OperatingGroup[]): Unit {
  const next = { ...loaded };
  if (sent.fleetNumber !== undefined) next.fleetNumber = sent.fleetNumber;
  if (sent.registration !== undefined) next.registration = sent.registration || null;
  if (sent.description !== undefined) next.description = sent.description || null;
  if (sent.bodyType !== undefined) next.bodyType = sent.bodyType || null;
  if (sent.unitDescriptor !== undefined) next.unitDescriptor = sent.unitDescriptor || null;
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

export function UnitEditForm({ unit }: { unit: Unit }) {
  const tenantKey = getDevTenantId() ?? "default";
  const depots = useQuery({ queryKey: depotsKey(tenantKey), queryFn: () => fetchDepots() });
  const groups = useQuery({
    queryKey: operatingGroupsKey(tenantKey),
    queryFn: () => fetchOperatingGroups(),
  });

  const seed = useRef(unit);
  const sentPatch = useRef<UnitPatch | null>(null);

  const [fleetNumber, setFleetNumber] = useState(unit.fleetNumber);
  const [fleetNumberMissing, setFleetNumberMissing] = useState(false);
  const focusInvalid = useFocusInvalid();
  const [registration, setRegistration] = useState(unit.registration ?? "");
  const [description, setDescription] = useState(unit.description ?? "");
  const [bodyType, setBodyType] = useState(unit.bodyType ?? "");
  const [unitDescriptor, setUnitDescriptor] = useState(unit.unitDescriptor ?? "");
  const [homeDepotId, setHomeDepotId] = useState(unit.homeDepotId ?? "");
  const [operatingGroupId, setOperatingGroupId] = useState(unit.operatingGroupId ?? "");
  const [held, setHeld] = useState({ id: unit.operatingGroupId, name: unit.operatingGroupName });
  const [tags, setTags] = useState(unit.tags.join(", "));
  const [refusal, setRefusal] = useState("");
  const [question, setQuestion] = useState<{ body: UnitPatch; removed: RemovedText[] } | null>(
    null,
  );

  const save = useFormMutation({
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
  const asking = question !== null && !save.isSuccess;

  function closeQuestion() {
    if (!save.isPending) setQuestion(null);
  }

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const trimmedFleet = fleetNumber.trim();
    if (trimmedFleet === "") {
      setFleetNumberMissing(true);
      setRefusal("");
      save.reset();
      focusInvalid(e.currentTarget);
      return;
    }
    const body: UnitPatch = {};

    const loaded = seed.current;

    const removed: RemovedText[] = [];
    const texts: [ClearableText, string, string][] = [
      ["registration", "Registration", registration],
      ["description", "Description", description],
      ["bodyType", "Body type", bodyType],
      ["unitDescriptor", "Unit descriptor", unitDescriptor],
    ];
    for (const [key, label, typed] of texts) {
      const next = typed.trim();
      const was = loaded[key] ?? "";
      if (next === was) continue;
      body[key] = next;
      if (next === "") removed.push({ label, value: was });
    }

    if (trimmedFleet !== loaded.fleetNumber) body.fleetNumber = trimmedFleet;

    if (homeDepotId !== (loaded.homeDepotId ?? "")) body.homeDepotId = homeDepotId;
    if (operatingGroupId !== (loaded.operatingGroupId ?? "")) {
      body.operatingGroupId = operatingGroupId;
    }

    const nextTags = tags
      .split(",")
      .map((t) => t.trim())
      .filter((t) => t !== "");
    if (!sameTags(nextTags, loaded.tags)) body.tags = nextTags;

    if (Object.keys(body).length === 0) {
      setRefusal(NOTHING_CHANGED);
      return;
    }
    setRefusal("");
    if (removed.length > 0) {
      save.reset();
      setQuestion({ body, removed });
      return;
    }
    setQuestion(null);
    save.submit(body);
  }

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

      <form className="unit-form" onSubmit={submit} noValidate>
        <Field
          label="Fleet number"
          error={fleetNumberMissing ? "Enter the fleet number." : undefined}
        >
          <TextInput
            id="unit-fleet-number"
            mono
            value={fleetNumber}
            onChange={(e) => {
              setFleetNumber(e.target.value);
              setFleetNumberMissing(false);
            }}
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

        <Field label="Tags">
          <TextInput id="unit-tags" value={tags} onChange={(e) => setTags(e.target.value)} />
        </Field>

        <Button variant="primary" type="submit" disabled={save.isPending}>
          {save.isPending ? "Saving…" : "Save changes"}
        </Button>
      </form>

      {save.isSuccess && refusal === "" && <p role="status">The unit was saved.</p>}
      {refusal !== "" && <p role="alert">{refusal}</p>}
      {!asking && <RefusalAlert error={save.error} wording={EDIT_WORDING} />}

      {question !== null && (
        <Dialog
          open={asking}
          onClose={closeQuestion}
          title={`Remove details from ${unit.fleetNumber}?`}
          description="These boxes are empty now. Saving removes what they held:"
          actions={
            <>
              <Button
                variant="primary"
                disabled={save.isPending}
                onClick={() => save.submit(question.body)}
              >
                Remove and save
              </Button>
              <Button variant="ghost" disabled={save.isPending} onClick={closeQuestion}>
                Cancel
              </Button>
              <IconButton label="Close" icon={CloseIcon} onClick={closeQuestion} />
            </>
          }
        >
          <KeyValue items={question.removed} />
          <RefusalAlert error={save.error} wording={EDIT_WORDING} />
        </Dialog>
      )}
    </Card>
  );
}
