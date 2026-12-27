import { useState, type ReactNode, type RefObject } from "react";

import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { IconButton } from "./IconButton";
import { CloseIcon } from "./icons/Close";
import "./ConfirmDialog.css";

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  children: ReactNode;
  action: string;
  keep: string;
  tone?: "default" | "danger";
  busy: boolean;
  refusal?: ReactNode;
  onConfirm: () => void;
  onClose: () => void;
  returnTo?: RefObject<HTMLElement | null>;
}

export function ConfirmDialog({
  open,
  title,
  children,
  action,
  keep,
  tone = "default",
  busy,
  refusal,
  onConfirm,
  onClose,
  returnTo,
}: ConfirmDialogProps) {
  const [refusedBefore, setRefusedBefore] = useState<ReactNode>(null);
  const close = () => {
    if (!busy) onClose();
  };
  const confirm = () => {
    setRefusedBefore(refusal);
    onConfirm();
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      title={title}
      tone={tone}
      returnTo={returnTo}
      className="tr-confirm"
      actions={
        <>
          {busy ? (
            <div key="before" className="tr-confirm__refusal" style={{ visibility: "hidden" }}>
              {refusedBefore}
            </div>
          ) : (
            <div key="now" className="tr-confirm__refusal">
              {refusal}
            </div>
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
      {children}
    </Dialog>
  );
}
