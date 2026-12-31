import { useId, useState, type MouseEvent, type ReactNode, type RefObject } from "react";

import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { IconButton } from "./IconButton";
import { CloseIcon } from "./icons/Close";
import { InQuestion } from "./question";
import "./ConfirmDialog.css";

export interface ConfirmDialogProps {
  open: boolean;
  title: ReactNode;
  children: ReactNode;
  field?: ReactNode;
  cannotBeUndone: boolean;
  action: string;
  keep: string;
  tone?: "default" | "danger";
  busy: boolean;
  refusal?: ReactNode;
  onConfirm: () => void;
  onClose: () => void;
  returnTo: RefObject<HTMLElement | null>;
}

export function ConfirmDialog({ open, ...question }: ConfirmDialogProps) {
  return open ? <Question {...question} /> : null;
}

function bringIntoSight(refusal: HTMLDivElement | null) {
  if (refusal?.hasChildNodes()) refusal.parentElement?.scrollIntoView({ block: "nearest" });
}

function Question({
  title,
  children,
  field,
  cannotBeUndone,
  action,
  keep,
  tone = "default",
  busy,
  refusal,
  onConfirm,
  onClose,
  returnTo,
}: Omit<ConfirmDialogProps, "open">) {
  const [asked] = useState({ title, children });
  const saidId = useId();
  const finalId = useId();
  const [refusedBefore, setRefusedBefore] = useState<ReactNode>(null);
  const close = () => {
    if (!busy) onClose();
  };
  const confirm = ({ detail: clicksInARow }: MouseEvent) => {
    if (clicksInARow > 1) return;
    setRefusedBefore(refusal);
    onConfirm();
  };
  return (
    <Dialog
      open
      onClose={close}
      title={asked.title}
      returnTo={returnTo}
      className="tr-confirm"
      aria-describedby={cannotBeUndone ? `${saidId} ${finalId}` : saidId}
      actions={
        <>
          {busy ? (
            <div key="before" className="tr-confirm__refusal" style={{ visibility: "hidden" }}>
              {refusedBefore}
            </div>
          ) : (
            <div key="now" ref={bringIntoSight} className="tr-confirm__refusal">
              {refusal}
            </div>
          )}
          {cannotBeUndone && (
            <p className="tr-confirm__final" id={finalId}>
              <strong>This cannot be undone.</strong>
            </p>
          )}
          <Button variant="ghost" disabled={busy} onClick={close}>
            {keep}
          </Button>
          <Button
            variant={tone === "danger" ? "danger" : "primary"}
            loading={busy}
            onClick={confirm}
          >
            {action}
          </Button>
          <IconButton
            label="Close"
            icon={CloseIcon}
            disabled={busy}
            onClick={close}
            className="tr-confirm__close"
          />
        </>
      }
    >
      <InQuestion value>
        <div className="tr-confirm__said" id={saidId}>
          {asked.children}
        </div>
        {field}
      </InQuestion>
    </Dialog>
  );
}
