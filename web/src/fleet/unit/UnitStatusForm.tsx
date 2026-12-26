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

export function UnitStatusForm({ unit }: { unit: Unit }) {
  const tenantKey = getDevTenantId() ?? "default";
  const [chosen, setChosen] = useState<VehicleStatus | null>(null);
  const [reason, setReason] = useState("");
  const [readStatus, setReadStatus] = useState(unit.status);
  const [current, setCurrent] = useState(unit.status);
  if (unit.status !== readStatus) {
    setReadStatus(unit.status);
    setCurrent(unit.status);
    if (chosen === unit.status) setChosen(null);
  }
  const status = chosen ?? current;

  const change = useFormMutation({
    mutate: (sent: StatusChange) => setUnitStatus(unit.id, sent).then(() => sent),
    invalidate: [unitKey(unit.id), vehiclesKey(tenantKey)],
    onSuccess: (sent) => {
      setCurrent(sent.status);
      setChosen((choice) => (choice === sent.status ? null : choice));
      setReason((typed) => (typed === sent.reason ? "" : typed));
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (chosen === null) return;
    change.submit({
      status: chosen,
      reason: chosen === "DISPOSED" ? reason : undefined,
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
              setChosen(UNIT_STATUSES.find((s) => s.value === e.target.value)?.value ?? null)
            }
            options={UNIT_STATUSES}
          />
        </Field>

        {status === "DISPOSED" && (
          <Field label="Reason">
            <TextInput
              id={`unit-status-reason-${unit.id}`}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              required
            />
          </Field>
        )}

        <Button variant="primary" type="submit" disabled={change.isPending || status === current}>
          {change.isPending ? "Setting…" : "Set status"}
        </Button>
      </form>

      {change.isSuccess && <p role="status">The status was changed.</p>}
      {change.error !== null && <p role="alert">{refusalMessage(change.error, STATUS_WORDING)}</p>}
    </Card>
  );
}
