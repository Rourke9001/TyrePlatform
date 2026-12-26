import { useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";

import { scheduleTask, type NewTask } from "../../api/tasks";
import { fetchUnitTrip } from "../../api/trips";
import type { Unit } from "../../api/units";
import { refusalMessage, type RefusalWording } from "../../api/refusal";
import { useTenantDate } from "../../time/tenantTime";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { Field } from "../../ui/Field";
import { TextInput } from "../../ui/TextInput";
import { useFormMutation } from "../useFormMutation";
import { DriverPicker } from "./DriverPicker";
import { tripBlockersPrefix, unitTasksKey, unitTripKey } from "./queryKeys";

const SCHEDULE_WORDING: RefusalWording = {
  speakable: ["TY018", "TY012"],
  forbidden: "You do not have permission to schedule an inspection.",
  fallback: "The inspection could not be scheduled. Retry.",
};

export function ScheduleInspectionForm({ unit }: { unit: Unit }) {
  const trip = useQuery({
    queryKey: unitTripKey(unit.id),
    queryFn: () => fetchUnitTrip(unit.id),
  });

  const [nomineeId, setNomineeId] = useState("");
  const [dueOn, setDueOn] = useState("");
  const tenantDate = useTenantDate();
  const covered = trip.data?.trip ?? null;

  const schedule = useFormMutation({
    mutate: (body: NewTask) => scheduleTask(unit.id, body),
    invalidate: [unitTasksKey(unit.id), tripBlockersPrefix()],
    onSuccess: () => {
      setNomineeId("");
      setDueOn("");
    },
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    const body: NewTask = {};
    if (covered === null && nomineeId !== "") {
      body.nomineeUserId = nomineeId;
    }
    if (dueOn.trim() !== "") {
      body.dueOn = dueOn;
    }
    schedule.submit(body);
  }

  return (
    <Card title="Schedule an inspection" padding="md">
      {trip.isError && (
        <>
          <p role="alert">Who holds this unit could not be loaded.</p>
          <Button onClick={() => void trip.refetch()}>Retry</Button>
        </>
      )}
      <form className="unit-form" onSubmit={submit}>
        {covered !== null && (
          <p className="unit-hint">
            This inspection goes to {covered.driver.displayName}, on the trip with{" "}
            {covered.motive.fleetNumber}.
          </p>
        )}
        {trip.isSuccess && covered === null && (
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
