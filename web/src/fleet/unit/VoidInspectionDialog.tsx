import { useState, type MouseEvent } from "react";

import type { InspectionUnit, UnitInspection } from "../../api/inspections";
import type { RefusalWording } from "../../api/refusal";
import { MAX_NOTE_LENGTH } from "../../api/textLimits";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { Field } from "../../ui/Field";
import { IconButton } from "../../ui/IconButton";
import { CloseIcon } from "../../ui/icons/Close";
import { TextArea } from "../../ui/TextArea";
import { useFocusInvalid } from "../../ui/useFocusInvalid";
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
}: {
  onClose: () => void;
  inspection: UnitInspection;
  units: InspectionUnit[];
  inspectedAtText: string;
  onVoided: () => void;
}) {
  const [reason, setReason] = useState("");
  const [missing, setMissing] = useState(false);
  const focusInvalid = useFocusInvalid();
  const write = useVoidInspection(inspection.inspectionId, onVoided);

  const close = () => {
    if (!write.isPending) onClose();
  };
  const confirm = (e: MouseEvent<HTMLElement>) => {
    if (reason.trim() === "") {
      setMissing(true);
      focusInvalid(e.currentTarget);
      return;
    }
    setMissing(false);
    write.submit(reason);
  };

  return (
    <Dialog
      open
      onClose={close}
      tone="danger"
      title="Void this inspection?"
      actions={
        <>
          <Button variant="danger" disabled={write.isPending} onClick={confirm}>
            Void inspection
          </Button>
          <Button variant="ghost" disabled={write.isPending} onClick={close}>
            Keep it
          </Button>
          <IconButton label="Close" icon={CloseIcon} onClick={close} />
        </>
      }
    >
      <p className="void-dialog-line">{`The inspection of ${inspectedAtText} by ${inspection.driver.displayName}, which read:`}</p>
      <ul className="void-dialog-units">
        {units.map((u) => (
          <li key={u.fleetNumber}>{u.fleetNumber}</li>
        ))}
      </ul>
      <p className="void-dialog-line">
        It stays on record, marked voided. Its readings stop counting toward condition, exceptions,
        wear rates and values for every unit listed. This cannot be undone, and it does not ask for
        a new inspection: schedule one from the unit&apos;s page if one is needed.
      </p>
      <Field label="Reason" error={missing ? "Give a reason for the void." : undefined}>
        <TextArea
          name="reason"
          autoComplete="off"
          value={reason}
          maxLength={MAX_NOTE_LENGTH}
          onChange={(e) => {
            setReason(e.target.value);
          }}
        />
      </Field>
      <RefusalAlert error={write.error} wording={VOID_WORDING} />
    </Dialog>
  );
}
