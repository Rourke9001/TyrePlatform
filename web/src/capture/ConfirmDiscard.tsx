import { useState } from "react";

import { Button } from "../ui/Button";
import "./capture.css";

export function ConfirmDiscard({
  trigger,
  question,
  consequence,
  confirm,
  onConfirm,
}: {
  trigger: string;
  question: string;
  consequence: string;
  confirm: string;
  onConfirm: () => void;
}) {
  const [open, setOpen] = useState(false);

  if (!open) {
    return (
      <Button variant="secondary" size="glove" block onClick={() => setOpen(true)}>
        {trigger}
      </Button>
    );
  }
  return (
    <section role="group" aria-label={question} className="cap-discard">
      <p className="cap-discard-q">{question}</p>
      <p className="cap-discard-cost">{consequence}</p>
      <div className="cap-discard-actions">
        <Button variant="primary" size="glove" onClick={() => setOpen(false)}>
          Keep it
        </Button>
        <Button variant="secondary" size="glove" onClick={onConfirm}>
          {confirm}
        </Button>
      </div>
    </section>
  );
}
