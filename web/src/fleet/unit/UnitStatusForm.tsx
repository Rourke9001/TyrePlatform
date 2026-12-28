import { type FormEvent, useRef, useState } from "react";

import { getDevTenantId } from "../../api/devTenant";
import type { RefusalWording } from "../../api/refusal";
import { setUnitStatus, type StatusChange, type Unit, type VehicleStatus } from "../../api/units";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { CannotBeUndone } from "../../ui/CannotBeUndone";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { Field } from "../../ui/Field";
import { Select } from "../../ui/Select";
import { TextInput } from "../../ui/TextInput";
import { useFocusInvalid } from "../../ui/useFocusInvalid";
import { Whole } from "../../ui/Whole";
import { RefusalAlert } from "../RefusalAlert";
import { useFormMutation } from "../useFormMutation";
import { unitKey, vehiclesKey } from "./queryKeys";
import { UNIT_STATUSES } from "./vocabulary";

const STATUS_WORDING: RefusalWording = {
  speakable: ["TY012", "TY016"],
  forbidden: "You do not have permission to change this unit's status.",
  fallback: "The status could not be changed. Try again, or call support if it keeps happening.",
};

interface Entry {
  chosen: VehicleStatus | null;
  reason: string;
}

interface StatusSave {
  change: StatusChange;
  typedReason: string;
}

export function UnitStatusForm({ unit, readAt }: { unit: Unit; readAt: number }) {
  const tenantKey = getDevTenantId() ?? "default";
  const [entry, setEntry] = useState<Entry>({ chosen: null, reason: "" });
  const { chosen, reason } = entry;
  const [reasonMissing, setReasonMissing] = useState(false);
  const focusInvalid = useFocusInvalid();
  const [savedSinceRead, setSavedSinceRead] = useState<VehicleStatus | null>(null);
  const [lastReadAt, setLastReadAt] = useState(readAt);
  if (readAt !== lastReadAt) {
    setLastReadAt(readAt);
    setSavedSinceRead(null);
    if (chosen === unit.status) setEntry({ chosen: null, reason });
  }
  const [asked, setAsked] = useState<StatusSave | null>(null);
  const setButton = useRef<HTMLButtonElement>(null);
  const current = savedSinceRead ?? unit.status;
  const status = chosen ?? current;

  const save = useFormMutation({
    mutate: ({ change, typedReason }: StatusSave) =>
      setUnitStatus(unit.id, change).then(() => ({ status: change.status, typedReason })),
    invalidate: [unitKey(unit.id), vehiclesKey(tenantKey)],
    onSuccess: (sent) => {
      setAsked(null);
      setSavedSinceRead(sent.status);
      setEntry((now) => {
        const reasonIsDone = sent.status === "DISPOSED" || now.chosen !== "DISPOSED";
        return {
          chosen: now.chosen === sent.status ? null : now.chosen,
          reason: reasonIsDone && now.reason === sent.typedReason ? "" : now.reason,
        };
      });
    },
  });

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (chosen === null) return;
    if (chosen === "DISPOSED") {
      if (reason.trim() === "") {
        setReasonMissing(true);
        focusInvalid(e.currentTarget);
        return;
      }
      save.reset();
      setAsked({ change: { status: chosen, reason }, typedReason: reason });
      return;
    }
    save.submit({ change: { status: chosen }, typedReason: reason });
  }

  return (
    <Card title="Status" padding="md">
      <form className="unit-form unit-form--row" onSubmit={submit}>
        <Field label="Status">
          <Select
            id={`unit-status-${unit.id}`}
            value={status}
            onChange={(e) =>
              setEntry({
                chosen: UNIT_STATUSES.find((s) => s.value === e.target.value)?.value ?? null,
                reason,
              })
            }
            options={UNIT_STATUSES}
          />
        </Field>

        {status === "DISPOSED" && (
          <Field
            label="Reason"
            error={reasonMissing ? "Give a reason for the disposal." : undefined}
          >
            <TextInput
              id={`unit-status-reason-${unit.id}`}
              value={reason}
              onChange={(e) => {
                setEntry({ chosen, reason: e.target.value });
                setReasonMissing(false);
              }}
              required
            />
          </Field>
        )}

        <Button
          ref={setButton}
          variant="primary"
          type="submit"
          disabled={save.isPending || status === current}
        >
          {save.isPending ? "Setting…" : "Set status"}
        </Button>
      </form>

      {save.isSuccess && <p role="status">The status was changed.</p>}
      {asked === null && <RefusalAlert error={save.error} wording={STATUS_WORDING} />}

      {asked !== null && (
        <ConfirmDialog
          open
          title={
            <>
              Set <Whole>{unit.fleetNumber}</Whole> to Disposed?
            </>
          }
          action="Set to Disposed"
          keep="Keep it"
          tone="danger"
          busy={save.isPending}
          refusal={<RefusalAlert error={save.error} wording={STATUS_WORDING} />}
          onConfirm={() => save.submit(asked)}
          onClose={() => setAsked(null)}
          returnTo={setButton}
        >
          <p>
            It leaves the fleet. Its history stays. <CannotBeUndone />
          </p>
          <p>
            If it comes back, it is added as a new{" "}
            {unit.unitKind === "TRAILER" ? "trailer" : "truck"} with another number.
          </p>
        </ConfirmDialog>
      )}
    </Card>
  );
}
