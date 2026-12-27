import { useRef, useState } from "react";

import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Field } from "../ui/Field";
import type { RefusalWording } from "../api/refusal";
import { MAX_NOTE_LENGTH } from "../api/textLimits";
import { RefusalAlert } from "../fleet/RefusalAlert";
import { TextArea } from "../ui/TextArea";
import { useFocusInvalid } from "../ui/useFocusInvalid";

export function ExceptionNoteDialog({
  title,
  action,
  keep,
  required,
  busy,
  error,
  wording,
  onClose,
  onSubmit,
}: {
  title: string;
  action: string;
  keep: string;
  required: boolean;
  busy: boolean;
  error: unknown;
  wording: RefusalWording;
  onClose: () => void;
  onSubmit: (note: string | null) => void;
}) {
  const [note, setNote] = useState("");
  const [missing, setMissing] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const focusInvalid = useFocusInvalid();

  const send = () => {
    const trimmed = note.trim();
    if (required && trimmed === "") {
      setMissing(true);
      if (field.current !== null) focusInvalid(field.current);
      return;
    }
    onSubmit(trimmed === "" ? null : trimmed);
  };

  return (
    <ConfirmDialog
      open
      title={title}
      action={action}
      keep={keep}
      busy={busy}
      refusal={<RefusalAlert error={error} wording={wording} />}
      onConfirm={send}
      onClose={onClose}
    >
      <Field
        label="What was done"
        optional={!required}
        error={missing ? "Say what was done." : undefined}
      >
        <TextArea
          ref={field}
          name="note"
          autoComplete="off"
          readOnly={busy}
          value={note}
          maxLength={MAX_NOTE_LENGTH}
          onChange={(e) => {
            setNote(e.target.value);
            setMissing(false);
          }}
        />
      </Field>
    </ConfirmDialog>
  );
}
