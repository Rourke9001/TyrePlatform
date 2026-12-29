import { useRef, useState, type RefObject } from "react";

import type { InspectionUnit, UnitInspection } from "../../api/inspections";
import type { RefusalWording } from "../../api/refusal";
import { MAX_NOTE_LENGTH } from "../../api/textLimits";
import { AndList } from "../../ui/AndList";
import { CannotBeUndone } from "../../ui/CannotBeUndone";
import { ConfirmDialog } from "../../ui/ConfirmDialog";
import { Field } from "../../ui/Field";
import { TextArea } from "../../ui/TextArea";
import { useFocusInvalid } from "../../ui/useFocusInvalid";
import { Whole } from "../../ui/Whole";
import { RefusalAlert } from "../RefusalAlert";
import { useVoidInspection } from "./inspections.data";

const VOID_WORDING: RefusalWording = {
  speakable: ["TY019", "TY012", "not_found"],
  forbidden: "Only a controller, depot manager or org admin can void an inspection.",
  fallback: "The void did not go through. Check your connection and try again.",
};

export function VoidInspectionDialog({
  onClose,
  inspection,
  units,
  inspectedAtText,
  onVoided,
  returnTo,
}: {
  onClose: () => void;
  inspection: UnitInspection;
  units: InspectionUnit[];
  inspectedAtText: string;
  onVoided: () => void;
  returnTo: RefObject<HTMLElement | null>;
}) {
  const [reason, setReason] = useState("");
  const [missing, setMissing] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const focusInvalid = useFocusInvalid();
  const write = useVoidInspection(inspection.inspectionId, onVoided);

  const confirm = () => {
    if (reason.trim() === "") {
      setMissing(true);
      if (field.current !== null) focusInvalid(field.current);
      return;
    }
    write.submit(reason);
  };

  return (
    <ConfirmDialog
      open
      title={
        <>
          Void the inspection of <Whole>{inspection.fleetNumber}</Whole>?
        </>
      }
      action="Void inspection"
      keep="Keep it"
      tone="danger"
      busy={write.isPending}
      refusal={<RefusalAlert error={write.error} wording={VOID_WORDING} />}
      onConfirm={confirm}
      onClose={onClose}
      returnTo={returnTo}
      field={
        <Field label="Reason" error={missing ? "Give a reason for the void." : undefined}>
          <TextArea
            ref={field}
            name="reason"
            autoComplete="off"
            readOnly={write.isPending}
            value={reason}
            maxLength={MAX_NOTE_LENGTH}
            onChange={(e) => {
              setReason(e.target.value);
              setMissing(false);
            }}
          />
        </Field>
      }
    >
      <p>
        Read on <Whole>{inspectedAtText}</Whole> by {inspection.driver.displayName}:{" "}
        <AndList>
          {units.map((u) => (
            <Whole key={u.fleetNumber}>{u.fleetNumber}</Whole>
          ))}
        </AndList>
        .
      </p>
      <p>
        It stays on record as voided, its readings stop counting, and no new inspection is asked
        for. <CannotBeUndone />
      </p>
    </ConfirmDialog>
  );
}
