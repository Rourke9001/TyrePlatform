import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useRef, useState } from "react";

import { ApiError } from "../../api/client";
import { getDevTenantId } from "../../api/devTenant";
import { refusalMessage, type RefusalWording } from "../../api/refusal";
import {
  type Depot,
  isDepotOrStore,
  type OperatingGroup,
  patchUnit,
  type Unit,
  unitChanged,
} from "../../api/units";
import { Load } from "../../office/Load";
import { theDepots, theOperatingGroups } from "../../office/reads";
import { Banner } from "../../ui/Banner";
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
import { depotsKey, operatingGroupsKey, rigsKey, unitKey, vehiclesKey } from "./queryKeys";
import { placeChoices } from "./unit.view";
import {
  afterOvertaken,
  afterSaving,
  boxesOf,
  type Box,
  type Changes,
  changesIn,
  LABELS,
  overtakenWords,
  shownIn,
  type Typed,
  typedIn,
} from "./unitEdits";

const EDIT_WORDING: RefusalWording = {
  speakable: ["fleet_number_taken", "unit_changed"],
  forbidden: "You do not have permission to edit this unit.",
  fallback: "The unit could not be saved. Try again, or call support if it keeps happening.",
};

const NOTHING_CHANGED = "Nothing has changed, so nothing was saved.";
const NO_FLEET_NUMBER = "Enter the fleet number.";

interface Press extends Changes {
  typed: Typed;
  at: Element | null;
}

interface UnitEditFormProps {
  unit: Unit;
  readAt: number;
}

export function UnitEditForm(props: UnitEditFormProps) {
  return (
    <Load of={theDepots()} beside quietWhileLoading>
      {(depots) => (
        <Load of={theOperatingGroups()} beside quietWhileLoading>
          {(groups) => <Details {...props} depots={depots ?? []} groups={groups ?? []} />}
        </Load>
      )}
    </Load>
  );
}

function Details({
  unit,
  readAt,
  depots,
  groups,
}: UnitEditFormProps & { depots: Depot[]; groups: OperatingGroup[] }) {
  const tenantKey = getDevTenantId() ?? "default";
  const saveButton = useRef<HTMLButtonElement>(null);
  const focusInvalid = useFocusInvalid();
  const [typed, setTyped] = useState<Typed>({});
  const [fleetNumberMissing, setFleetNumberMissing] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [asking, setAsking] = useState<Changes | null>(null);
  const [saved, setSaved] = useState<Unit | null>(null);
  const [lastReadAt, setLastReadAt] = useState(readAt);
  if (readAt !== lastReadAt) {
    setLastReadAt(readAt);
    setSaved(null);
  }
  const newest = saved ?? unit;
  const boxes = boxesOf(newest);
  const depotChoices = placeChoices(
    depots,
    newest.homeDepotId,
    newest.homeDepotName,
    depots.filter(isDepotOrStore),
  );
  const groupChoices = placeChoices(groups, newest.operatingGroupId, newest.operatingGroupName);
  const shown = (box: Box) => shownIn(typed, boxes, box);
  const type = (box: Box) => (e: { target: { value: string } }) => {
    const { value } = e.target;
    setTyped((now) => typedIn(now, boxes, box, value));
  };
  const field = (box: Box, error = overtakenWords(typed, box)) => ({ label: LABELS[box], error });

  const stillWaits = (press: Press) => document.activeElement === press.at && typed === press.typed;
  const leadToTheLine = () => {
    saveButton.current?.focus();
    saveButton.current?.scrollIntoView({ block: "nearest" });
  };

  const queryClient = useQueryClient();
  const readElsewhere = [unitKey(unit.id), vehiclesKey(tenantKey), rigsKey(tenantKey)];
  const save = useFormMutation({
    mutate: (press: Press) => patchUnit(unit.id, press.edits).then((answer) => ({ answer, press })),
    invalidate: readElsewhere,
    onSuccess: ({ answer, press }) => {
      setSaved(answer);
      setTyped((now) => afterSaving(now, press.sent));
      setAsking(null);
      if (asking === null && stillWaits(press)) leadToTheLine();
    },
    onError: (error, press) => {
      if (error instanceof ApiError && [409, 422].includes(error.status)) {
        const lists = [depotsKey(tenantKey), operatingGroupsKey(tenantKey)];
        for (const queryKey of [...readElsewhere, ...lists]) {
          void queryClient.invalidateQueries({ queryKey });
        }
      }
      const now = unitChanged(error);
      if (now === null) {
        if (asking === null && stillWaits(press)) leadToTheLine();
        return;
      }
      const overtaken = afterOvertaken(typed, now);
      const words = now.changed.map((box) => overtakenWords(overtaken, box, LABELS[box]));
      setSaved(now.unit);
      setTyped((latest) => afterOvertaken(latest, now));
      setRefusal(words.filter(Boolean).join(" ") || null);
      setAsking(null);
      if (stillWaits(press) && saveButton.current) focusInvalid(saveButton.current);
    },
  });
  const press = (changes: Changes) =>
    save.submit({ ...changes, typed, at: document.activeElement });

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (shown("fleetNumber").trim() === "") {
      setFleetNumberMissing(true);
      setRefusal(null);
      save.reset();
      focusInvalid(e.currentTarget);
      return;
    }
    const changes = changesIn(typed, boxes);
    if (Object.keys(changes.edits).length === 0) {
      setRefusal(NOTHING_CHANGED);
      save.reset();
      leadToTheLine();
      return;
    }
    setRefusal(null);
    if (changes.emptied.length > 0) {
      save.reset();
      setAsking(changes);
      return;
    }
    press(changes);
  }

  const answered = save.error === null ? null : refusalMessage(save.error, EDIT_WORDING);
  const notSaved = refusal ?? (fleetNumberMissing ? NO_FLEET_NUMBER : answered);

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
        <Field {...field("fleetNumber", fleetNumberMissing ? NO_FLEET_NUMBER : undefined)}>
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

        <Field {...field("registration")}>
          <TextInput
            id="unit-registration"
            mono
            value={shown("registration")}
            onChange={type("registration")}
          />
        </Field>

        <Field {...field("description")}>
          <TextInput
            id="unit-description"
            value={shown("description")}
            onChange={type("description")}
          />
        </Field>

        <Field {...field("bodyType")}>
          <TextInput id="unit-body-type" value={shown("bodyType")} onChange={type("bodyType")} />
        </Field>

        <Field {...field("unitDescriptor")}>
          <TextInput
            id="unit-descriptor"
            value={shown("unitDescriptor")}
            onChange={type("unitDescriptor")}
          />
        </Field>

        <Load of={theDepots()}>
          {() => (
            <Field {...field("homeDepotId")}>
              <Select
                id="unit-home-depot"
                value={shown("homeDepotId")}
                onChange={type("homeDepotId")}
                options={depotChoices}
              />
            </Field>
          )}
        </Load>

        <Load of={theOperatingGroups()}>
          {() =>
            (groupChoices.length > 1 || typed.operatingGroupId !== undefined) && (
              <Field {...field("operatingGroupId")}>
                <Select
                  id="unit-operating-group"
                  value={shown("operatingGroupId")}
                  onChange={type("operatingGroupId")}
                  options={groupChoices}
                />
              </Field>
            )
          }
        </Load>

        <Field label={LABELS.tags}>
          <TextInput id="unit-tags" value={shown("tags")} onChange={type("tags")} />
        </Field>

        <Button ref={saveButton} variant="primary" type="submit" loading={save.isPending}>
          Save changes
        </Button>
        <Banner tone="success" title={save.isSuccess ? "The unit was saved." : null} />
        <Banner tone="critical" title={asking === null ? notSaved : null} />
      </form>

      <ConfirmDialog
        open={asking !== null}
        title={
          <>
            Remove details from <Whole>{unit.fleetNumber}</Whole>?
          </>
        }
        action="Remove and save"
        keep="Go back"
        cannotBeUndone={false}
        busy={save.isPending}
        refusal={<RefusalAlert error={save.error} wording={EDIT_WORDING} />}
        onConfirm={() => asking !== null && press(asking)}
        onClose={() => setAsking(null)}
        returnTo={saveButton}
      >
        <p>These boxes are empty now. Saving removes what they held:</p>
        <KeyValue items={asking?.emptied ?? []} />
      </ConfirmDialog>
    </Card>
  );
}
