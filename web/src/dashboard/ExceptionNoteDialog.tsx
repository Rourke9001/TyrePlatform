import { useRef, useState } from "react";

import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Field } from "../ui/Field";
import { IconButton } from "../ui/IconButton";
import { CloseIcon } from "../ui/icons/Close";
import type { RefusalWording } from "../api/refusal";
import { RefusalAlert } from "../fleet/RefusalAlert";
import { TextArea } from "../ui/TextArea";

// The note a close needs (FR-EXC-009) and mark actioned offers (U264 item
// 2). The form stops at 200 characters, the server's bound, which stays the
// authority (exception_moves.go). A blank optional note is sent as null.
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
  // The server's refusal of the last send, in the page's wording.
  error: unknown;
  wording: RefusalWording;
  onClose: () => void;
  onSubmit: (note: string | null) => void;
}) {
  const [note, setNote] = useState("");
  const [missing, setMissing] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);

  // Escape, Close and the backdrop leave it open while the write is pending.
  const close = () => {
    if (!pending) onClose();
  };
  const send = () => {
    const trimmed = note.trim();
    if (required && trimmed === "") {
      // Focused, so the error is read with the field it names.
      setMissing(true);
      field.current?.focus();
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
          ref={field}
          name="note"
          autoComplete="off"
          value={note}
          maxLength={200}
          onChange={(e) => {
            setNote(e.target.value);
          }}
        />
      </Field>
      <RefusalAlert error={error} wording={wording} />
    </Dialog>
  );
}
