import { type FormEvent, useState } from "react";

import { getDevTenantId } from "../../api/devTenant";
import { refusalMessage, type RefusalWording } from "../../api/refusal";
import { setUnitStatus, type StatusChange, type Unit, type VehicleStatus } from "../../api/units";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { Field } from "../../ui/Field";
import { Select } from "../../ui/Select";
import { TextInput } from "../../ui/TextInput";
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

export function UnitStatusForm({ unit, readAt }: { unit: Unit; readAt: number }) {
  const tenantKey = getDevTenantId() ?? "default";
  const [entry, setEntry] = useState<Entry>({ chosen: null, reason: "" });
  const { chosen, reason } = entry;
  const [savedSinceRead, setSavedSinceRead] = useState<VehicleStatus | null>(null);
  const [lastReadAt, setLastReadAt] = useState(readAt);
  if (readAt !== lastReadAt) {
    setLastReadAt(readAt);
    setSavedSinceRead(null);
    if (chosen === unit.status) setEntry({ chosen: null, reason });
  }
  const current = savedSinceRead ?? unit.status;
  const status = chosen ?? current;

  const save = useFormMutation({
    mutate: ({ change, typedReason }: { change: StatusChange; typedReason: string }) =>
      setUnitStatus(unit.id, change).then(() => ({ status: change.status, typedReason })),
    invalidate: [unitKey(unit.id), vehiclesKey(tenantKey)],
    onSuccess: (sent) => {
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

  function submit(e: FormEvent) {
    e.preventDefault();
    if (chosen === null) return;
    save.submit({
      change: { status: chosen, reason: chosen === "DISPOSED" ? reason : undefined },
      typedReason: reason,
    });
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
          <Field label="Reason">
            <TextInput
              id={`unit-status-reason-${unit.id}`}
              value={reason}
              onChange={(e) => setEntry({ chosen, reason: e.target.value })}
              required
            />
          </Field>
        )}

        <Button variant="primary" type="submit" disabled={save.isPending || status === current}>
          {save.isPending ? "Setting…" : "Set status"}
        </Button>
      </form>

      {save.isSuccess && <p role="status">The status was changed.</p>}
      {save.error !== null && <p role="alert">{refusalMessage(save.error, STATUS_WORDING)}</p>}
    </Card>
  );
}
