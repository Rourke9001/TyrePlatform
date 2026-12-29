import { type FormEvent, useRef, useState } from "react";

import { getDevTenantId } from "../../api/devTenant";
import type { RefusalWording } from "../../api/refusal";
import { patchUnit, type Unit, type UnitPatch } from "../../api/units";
import { Load } from "../../office/Load";
import { theDepots, theOperatingGroups } from "../../office/reads";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { Field } from "../../ui/Field";
import { KeyValue } from "../../ui/KeyValue";
import { Select } from "../../ui/Select";
import { TextInput } from "../../ui/TextInput";
import { useFocusInvalid } from "../../ui/useFocusInvalid";
import { Whole } from "../../ui/Whole";
import { RefusalAlert } from "../RefusalAlert";
import { useFormMutation } from "../useFormMutation";
import { dashboardRefreshKeys, rigsKey, unitKey, vehiclesKey } from "./queryKeys";
import { operatingGroupChoices } from "./unit.view";
import {
  afterSaving,
  boxesOf,
  changesIn,
  shownIn,
  typedIn,
  type Box,
  type Typed,
} from "./unitEdits";

const EDIT_WORDING: RefusalWording = {
  speakable: ["fleet_number_taken"],
  forbidden: "You do not have permission to edit this unit.",
  fallback: "The unit could not be saved. Try again, or call support if it keeps happening.",
};

const NOTHING_CHANGED = "Nothing has changed, so nothing was saved.";

export function UnitEditForm({ unit, readAt }: { unit: Unit; readAt: number }) {
  const tenantKey = getDevTenantId() ?? "default";
  const saveButton = useRef<HTMLButtonElement>(null);
  const focusInvalid = useFocusInvalid();
  const [typed, setTyped] = useState<Typed>({});
  const [fleetNumberMissing, setFleetNumberMissing] = useState(false);
  const [refusal, setRefusal] = useState("");
  const [asking, setAsking] = useState(false);
  const [saved, setSaved] = useState<Unit | null>(null);
  const [lastReadAt, setLastReadAt] = useState(readAt);
  if (readAt !== lastReadAt) {
    setLastReadAt(readAt);
    setSaved(null);
  }
  const newest = saved ?? unit;
  const boxes = boxesOf(newest);
  const { body, sent, emptied } = changesIn(typed, boxes);
  const shown = (box: Box) => shownIn(typed, boxes, box);
  const type = (box: Box) => (e: { target: { value: string } }) => {
    const { value } = e.target;
    setTyped((now) => typedIn(now, boxes, box, value));
  };

  const save = useFormMutation({
    mutate: (changes: { body: UnitPatch; sent: Typed }) =>
      patchUnit(unit.id, changes.body).then((answer) => ({ answer, sent: changes.sent })),
    invalidate: [
      unitKey(unit.id),
      vehiclesKey(tenantKey),
      rigsKey(tenantKey),
      ...dashboardRefreshKeys(tenantKey),
    ],
    onSuccess: ({ answer, sent: done }) => {
      setSaved(answer);
      setTyped((now) => afterSaving(now, done));
      setAsking(false);
    },
  });

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (shown("fleetNumber").trim() === "") {
      setFleetNumberMissing(true);
      setRefusal("");
      save.reset();
      focusInvalid(e.currentTarget);
      return;
    }
    if (Object.keys(body).length === 0) {
      setRefusal(NOTHING_CHANGED);
      return;
    }
    setRefusal("");
    if (emptied.length > 0) {
      save.reset();
      setAsking(true);
      return;
    }
    save.submit({ body, sent });
  }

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
            value={shown("fleetNumber")}
            onChange={(e) => {
              type("fleetNumber")(e);
              setFleetNumberMissing(false);
            }}
            required
          />
        </Field>

        <Field label="Registration">
          <TextInput
            id="unit-registration"
            mono
            value={shown("registration")}
            onChange={type("registration")}
          />
        </Field>

        <Field label="Description">
          <TextInput
            id="unit-description"
            value={shown("description")}
            onChange={type("description")}
          />
        </Field>

        <Field label="Body type">
          <TextInput id="unit-body-type" value={shown("bodyType")} onChange={type("bodyType")} />
        </Field>

        <Field label="Unit descriptor">
          <TextInput
            id="unit-descriptor"
            value={shown("unitDescriptor")}
            onChange={type("unitDescriptor")}
          />
        </Field>

        <Load of={theDepots()}>
          {(depots) => (
            <Field label="Home depot">
              <Select
                id="unit-home-depot"
                value={shown("homeDepotId")}
                onChange={type("homeDepotId")}
                options={[
                  { value: "", label: "None" },
                  ...depots.map((d) => ({ value: d.id, label: d.name })),
                ]}
              />
            </Field>
          )}
        </Load>

        <Load of={theOperatingGroups()}>
          {(groups) => {
            const choices = operatingGroupChoices(
              groups,
              newest.operatingGroupId,
              newest.operatingGroupName,
            );
            return (
              choices !== null && (
                <Field label="Operating group">
                  <Select
                    id="unit-operating-group"
                    value={shown("operatingGroupId")}
                    onChange={type("operatingGroupId")}
                    options={choices}
                  />
                </Field>
              )
            );
          }}
        </Load>

        <Field label="Tags">
          <TextInput id="unit-tags" value={shown("tags")} onChange={type("tags")} />
        </Field>

        <Button ref={saveButton} variant="primary" type="submit" disabled={save.isPending}>
          {save.isPending ? "Saving…" : "Save changes"}
        </Button>
      </form>

      {save.isSuccess && refusal === "" && <p role="status">The unit was saved.</p>}
      {refusal !== "" && <p role="alert">{refusal}</p>}
      {!asking && <RefusalAlert error={save.error} wording={EDIT_WORDING} />}

      <ConfirmDialog
        open={asking}
        title={
          <>
            Remove details from <Whole>{unit.fleetNumber}</Whole>?
          </>
        }
        action="Remove and save"
        keep="Go back"
        busy={save.isPending}
        refusal={<RefusalAlert error={save.error} wording={EDIT_WORDING} />}
        onConfirm={() => save.submit({ body, sent })}
        onClose={() => setAsking(false)}
        returnTo={saveButton}
      >
        <p>These boxes are empty now. Saving removes what they held:</p>
        <KeyValue items={emptied} />
      </ConfirmDialog>
    </Card>
  );
}
