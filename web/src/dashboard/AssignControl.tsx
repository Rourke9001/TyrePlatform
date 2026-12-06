import type { Assignee } from "../api/exceptions";
import { absenceLabel } from "../domain/vocabulary";
import { Field } from "../ui/Field";
import { Select, type SelectOption } from "../ui/Select";

// Who the record goes to, from the people the server says can take it
// (app.exception_assignees, U264 item 1). Nobody comes first and clears it.
// Choosing sends at once; the page reads the record back. A current
// assignee the server does not offer (deactivated, or out of the unit's
// depot) stays shown and cannot be chosen back, so Nobody is still a change
// (Review Focus 5).
export function AssignControl({
  assignees,
  current,
  currentName,
  pending,
  onChoose,
}: {
  assignees: Assignee[];
  current: string | null;
  currentName: string | null;
  pending: boolean;
  onChoose: (userId: string | null) => void;
}) {
  const options: SelectOption[] = [
    { value: "", label: absenceLabel("unassigned") },
    ...assignees.map((a) => ({ value: a.userId, label: a.displayName })),
  ];
  if (current !== null && !assignees.some((a) => a.userId === current)) {
    options.push({ value: current, label: currentName ?? absenceLabel("unknown"), disabled: true });
  }
  return (
    <Field label="Assign to">
      <Select
        name="assignee"
        value={current ?? ""}
        disabled={pending}
        options={options}
        onChange={(e) => {
          onChoose(e.target.value === "" ? null : e.target.value);
        }}
      />
    </Field>
  );
}
