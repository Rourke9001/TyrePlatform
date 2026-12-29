import { useState, type FormEvent } from "react";

import { refusalMessage, type RefusalWording } from "../../api/refusal";
import { nominate } from "../../api/tasks";
import type { Driver } from "../../api/trips";
import { Button } from "../../ui/Button";
import { useFormMutation } from "../useFormMutation";
import { DriverSelect } from "./DriverPicker";
import { unitTasksKey } from "./queryKeys";

const NOMINATE_WORDING: RefusalWording = {
  speakable: ["TY018", "TY012"],
  forbidden: "You do not have permission to nominate a driver.",
  fallback: "The driver could not be nominated. Retry.",
};

export function NominateControl({
  taskId,
  unitId,
  drivers,
  label = "Driver",
}: {
  taskId: string;
  unitId: string;
  drivers: Driver[];
  label?: string;
}) {
  const [userId, setUserId] = useState("");
  const nomination = useFormMutation({
    mutate: (id: string) => nominate(taskId, { userId: id }),
    invalidate: [unitTasksKey(unitId)],
    onSuccess: () => setUserId(""),
  });

  const driver = drivers.find((d) => d.userId === userId);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (driver === undefined) return;
    nomination.submit(driver.userId);
  }

  return (
    <form className="unit-form unit-form--row" onSubmit={submit}>
      <DriverSelect
        id={`nominate-${taskId}`}
        label={label}
        value={driver?.userId ?? ""}
        onChange={setUserId}
        placeholder="Choose…"
        drivers={drivers}
      />
      <Button
        variant="primary"
        type="submit"
        disabled={driver === undefined || nomination.isPending}
      >
        {nomination.isPending ? "Nominating…" : "Nominate"}
      </Button>
      {nomination.error !== null && (
        <p role="alert">{refusalMessage(nomination.error, NOMINATE_WORDING)}</p>
      )}
    </form>
  );
}
