import { useState, type FormEvent } from "react";

import { refusalMessage, type RefusalWording } from "../../api/refusal";
import { nominate } from "../../api/tasks";
import { Button } from "../../ui/Button";
import { useFormMutation } from "../useFormMutation";
import { DriverPicker } from "./DriverPicker";
import { unitTasksKey } from "./queryKeys";

const NOMINATE_WORDING: RefusalWording = {
  speakable: ["TY018", "TY012"],
  forbidden: "You do not have permission to nominate a driver.",
  fallback: "The driver could not be nominated. Retry.",
};

export function NominateControl({
  taskId,
  unitId,
  label = "Driver",
}: {
  taskId: string;
  unitId: string;
  label?: string;
}) {
  const [userId, setUserId] = useState("");
  const nomination = useFormMutation({
    mutate: (id: string) => nominate(taskId, { userId: id }),
    invalidate: [unitTasksKey(unitId)],
    onSuccess: () => setUserId(""),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (userId === "") return;
    nomination.submit(userId);
  }

  return (
    <form className="unit-form unit-form--row" onSubmit={submit}>
      <DriverPicker
        id={`nominate-${taskId}`}
        label={label}
        value={userId}
        onChange={setUserId}
        placeholder="Choose…"
      />
      <Button variant="primary" type="submit" disabled={userId === "" || nomination.isPending}>
        {nomination.isPending ? "Nominating…" : "Nominate"}
      </Button>
      {nomination.error !== null && (
        <p role="alert">{refusalMessage(nomination.error, NOMINATE_WORDING)}</p>
      )}
    </form>
  );
}
