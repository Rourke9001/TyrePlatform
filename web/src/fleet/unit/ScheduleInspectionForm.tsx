import { useState, type FormEvent } from "react";

import { scheduleTask, type NewTask } from "../../api/tasks";
import type { Unit } from "../../api/units";
import { refusalMessage, type RefusalWording } from "../../api/refusal";
import { Load } from "../../office/Load";
import { itsTrip } from "../../office/reads";
import { useTenantDate } from "../../time/tenantTime";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { Field } from "../../ui/Field";
import { TextInput } from "../../ui/TextInput";
import { useFormMutation } from "../useFormMutation";
import { DriverPicker } from "./DriverPicker";
import { tripBlockersPrefix, unitTasksKey } from "./queryKeys";

const SCHEDULE_WORDING: RefusalWording = {
  speakable: ["TY018", "TY012"],
  forbidden: "You do not have permission to schedule an inspection.",
  fallback: "The inspection could not be scheduled. Retry.",
};

export function ScheduleInspectionForm({ unit }: { unit: Unit }) {
  const [nomineeId, setNomineeId] = useState("");
  const [dueOn, setDueOn] = useState("");
  const tenantDate = useTenantDate();

  const schedule = useFormMutation({
    mutate: (body: NewTask) => scheduleTask(unit.id, body),
    invalidate: [unitTasksKey(unit.id), tripBlockersPrefix()],
    onSuccess: () => {
      setNomineeId("");
      setDueOn("");
    },
  });

  function submit(e: FormEvent, free: boolean) {
    e.preventDefault();
    const body: NewTask = {};
    if (free && nomineeId !== "") {
      body.nomineeUserId = nomineeId;
    }
    if (dueOn.trim() !== "") {
      body.dueOn = dueOn;
    }
    schedule.submit(body);
  }

  return (
    <Card title="Schedule an inspection" padding="md">
      <div className="tr-stack">
        <Load of={itsTrip(unit.id)} beside>
          {(holder) => {
            const trip = holder?.trip ?? null;
            const free = holder !== null && trip === null;
            return (
              <form className="unit-form" onSubmit={(e) => submit(e, free)}>
                {trip !== null && (
                  <p className="unit-hint">
                    This inspection goes to {trip.driver.displayName}, on the trip with{" "}
                    {trip.motive.fleetNumber}.
                  </p>
                )}
                {free && (
                  <DriverPicker
                    id="taskDriver"
                    label="Driver"
                    value={nomineeId}
                    onChange={setNomineeId}
                    placeholder="Nobody yet"
                  />
                )}

                <Field label="Due" hint="Leave empty for today.">
                  <TextInput
                    id="taskDueOn"
                    type="date"
                    value={dueOn}
                    onChange={(e) => setDueOn(e.target.value)}
                  />
                </Field>

                <Button variant="primary" type="submit" disabled={schedule.isPending}>
                  {schedule.isPending ? "Scheduling…" : "Schedule inspection"}
                </Button>
              </form>
            );
          }}
        </Load>
      </div>

      {schedule.isSuccess &&
        schedule.result &&
        (schedule.result.responsibleDisplayName !== null ? (
          <p role="status">
            Inspection scheduled for {schedule.result.responsibleDisplayName}, due{" "}
            {tenantDate(schedule.result.dueAt)}.
          </p>
        ) : (
          <p role="status">
            Inspection scheduled, due {tenantDate(schedule.result.dueAt)}. No driver holds it yet.
          </p>
        ))}
      {schedule.error !== null && (
        <p role="alert">{refusalMessage(schedule.error, SCHEDULE_WORDING)}</p>
      )}
    </Card>
  );
}
