import { useState, type MouseEvent } from "react";

import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Field } from "../ui/Field";
import { IconButton } from "../ui/IconButton";
import { CloseIcon } from "../ui/icons/Close";
import type { RefusalWording } from "../api/refusal";
import { MAX_NOTE_LENGTH } from "../api/textLimits";
import { RefusalAlert } from "../fleet/RefusalAlert";
import { TextArea } from "../ui/TextArea";
import { useFocusInvalid } from "../ui/useFocusInvalid";

export function ExceptionNoteDialog({
  open,
  title,
  confirm,
  required,
  pending,
  error,
  wording,
  onClose,
  onSubmit,
}: {
  open: boolean;
  title: string;
  confirm: string;
  required: boolean;
  pending: boolean;
  error: unknown;
  wording: RefusalWording;
  onClose: () => void;
  onSubmit: (note: string | null) => void;
}) {
  const [note, setNote] = useState("");
  const [missing, setMissing] = useState(false);
  const focusInvalid = useFocusInvalid();

  const close = () => {
    if (!pending) onClose();
  };
  const send = (e: MouseEvent<HTMLElement>) => {
    const trimmed = note.trim();
    if (required && trimmed === "") {
      setMissing(true);
      focusInvalid(e.currentTarget);
      return;
    }
    setMissing(false);
    onSubmit(trimmed === "" ? null : trimmed);
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      title={title}
      actions={
        <>
          <Button variant="primary" disabled={pending} onClick={send}>
            {confirm}
          </Button>
          <Button variant="ghost" disabled={pending} onClick={close}>
            Cancel
          </Button>
          <IconButton label="Close" icon={CloseIcon} onClick={close} />
        </>
      }
    >
      <Field
        label="What was done"
        optional={!required}
        error={missing ? "Say what was done." : undefined}
      >
        <TextArea
          name="note"
          autoComplete="off"
          value={note}
          maxLength={MAX_NOTE_LENGTH}
          onChange={(e) => {
            setNote(e.target.value);
          }}
        />
      </Field>
      <RefusalAlert error={error} wording={wording} />
    </Dialog>
  );
}
