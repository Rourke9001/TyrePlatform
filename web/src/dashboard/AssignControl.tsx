import type { Assignee } from "../api/exceptions";
import { absenceLabel } from "../domain/vocabulary";
import { Field } from "../ui/Field";
import { Select } from "../ui/Select";

// Who the record goes to, from the people the server says can take it
// (app.exception_assignees, U264 item 1). Nobody comes first and clears it.
// Choosing sends at once; the page reads the record back.
export function AssignControl({
  assignees,
  current,
  pending,
  onChoose,
}: {
  assignees: Assignee[];
  current: string | null;
  pending: boolean;
  onChoose: (userId: string | null) => void;
}) {
  const options = [
    { value: "", label: absenceLabel("unassigned") },
    ...assignees.map((a) => ({ value: a.userId, label: a.displayName })),
  ];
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
