import type { Assignee } from "../api/exceptions";
import { absenceLabel } from "../domain/vocabulary";
import { Field } from "../ui/Field";
import { Select, type SelectOption } from "../ui/Select";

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
