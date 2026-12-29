import { useRef, useState, type ReactNode, type RefObject } from "react";

import { subjectPositionLabel } from "../domain/vocabulary";
import { CannotBeUndone } from "../ui/CannotBeUndone";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { Field } from "../ui/Field";
import type { ExceptionRow } from "../api/dashboard";
import type { RefusalWording } from "../api/refusal";
import { MAX_NOTE_LENGTH } from "../api/textLimits";
import { RefusalAlert } from "../fleet/RefusalAlert";
import { TextArea } from "../ui/TextArea";
import { useFocusInvalid } from "../ui/useFocusInvalid";
import { Whole } from "../ui/Whole";

const QUESTIONS = {
  action: {
    title: (thing: ReactNode) => <>Mark the exception on {thing} as actioned?</>,
    action: "Mark actioned",
    keep: "Go back",
    noteRequired: false,
  },
  close: {
    title: (thing: ReactNode) => <>Close the exception on {thing}?</>,
    action: "Close exception",
    keep: "Keep it open",
    noteRequired: true,
  },
};

function positionOf(e: ExceptionRow): string {
  return subjectPositionLabel(e.subjectType, e.positionCode, e.positionCode2, e.isSpare);
}

function Thing({ exception: e }: { exception: ExceptionRow }) {
  const truck = <Whole>{e.fleetNumber}</Whole>;
  if (e.positionCode2 !== null) {
    return (
      <>
        positions {positionOf(e)} of {truck}
      </>
    );
  }
  if (e.displayCode === null) return truck;
  return (
    <>
      tyre <Whole>{e.displayCode}</Whole>
    </>
  );
}

function Problem({ exception: e }: { exception: ExceptionRow }) {
  if (e.subjectType !== "TYRE") return `${e.ruleName}.`;
  return (
    <>
      <Whole>{e.fleetNumber}</Whole> position {positionOf(e)}: {e.ruleName}.
    </>
  );
}

export function ExceptionNoteDialog({
  asks,
  exception,
  busy,
  error,
  wording,
  onClose,
  onSubmit,
  returnTo,
}: {
  asks: keyof typeof QUESTIONS;
  exception: ExceptionRow;
  busy: boolean;
  error: unknown;
  wording: RefusalWording;
  onClose: () => void;
  onSubmit: (note: string | null) => void;
  returnTo: RefObject<HTMLElement | null>;
}) {
  const { title, action, keep, noteRequired } = QUESTIONS[asks];
  const [note, setNote] = useState("");
  const [missing, setMissing] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const focusInvalid = useFocusInvalid();

  const send = () => {
    const trimmed = note.trim();
    if (noteRequired && trimmed === "") {
      setMissing(true);
      if (field.current !== null) focusInvalid(field.current);
      return;
    }
    onSubmit(trimmed === "" ? null : trimmed);
  };

  return (
    <ConfirmDialog
      open
      title={title(<Thing exception={exception} />)}
      action={action}
      keep={keep}
      busy={busy}
      refusal={<RefusalAlert error={error} wording={wording} />}
      onConfirm={send}
      onClose={onClose}
      returnTo={returnTo}
      field={
        <Field
          label="What was done"
          optional={!noteRequired}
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
      }
    >
      <p>
        <Problem exception={exception} />
      </p>
      <p>
        <CannotBeUndone />
      </p>
    </ConfirmDialog>
  );
}
