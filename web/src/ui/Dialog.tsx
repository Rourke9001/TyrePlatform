import {
  Children,
  useId,
  useRef,
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
} from "react";

import { cx } from "./cx";
import { useFocusTrap } from "./focusTrap";
import { Icon } from "./Icon";
import { AlertIcon } from "./icons/Alert";
import "./Dialog.css";

export interface DialogProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  actions: ReactNode;
  tone?: "default" | "danger";
  contained?: boolean;
  dismissOnBackdrop?: boolean;
  returnTo?: RefObject<HTMLElement | SVGElement | null>;
}

export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  actions,
  tone = "default",
  contained,
  dismissOnBackdrop = false,
  returnTo,
  className,
  ...rest
}: DialogProps) {
  const panel = useRef<HTMLDivElement>(null);
  const pressedScrim = useRef(false);
  const releasedScrim = useRef(false);
  const titleId = useId();
  const describedId = useId();
  useFocusTrap(panel, open, onClose, returnTo);
  if (!open) return null;
  const drawn = (node: ReactNode) => Children.toArray(node).some((child) => child !== "");
  const hasDescription = drawn(description);
  const hasBody = drawn(children);
  const described = hasDescription || hasBody;
  return (
    <div
      className={cx("tr-dialog__scrim", contained && "tr-dialog__scrim--contained")}
      onMouseDown={(e) => {
        pressedScrim.current = e.target === e.currentTarget;
        releasedScrim.current = false;
      }}
      onMouseUp={(e) => {
        releasedScrim.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        const closes =
          dismissOnBackdrop &&
          pressedScrim.current &&
          releasedScrim.current &&
          e.target === e.currentTarget;
        pressedScrim.current = false;
        releasedScrim.current = false;
        if (closes) onClose();
      }}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={described ? describedId : undefined}
        tabIndex={-1}
        className={cx("tr-dialog", className)}
        {...rest}
      >
        {tone === "danger" ? (
          <span className="tr-dialog__icon" aria-hidden="true">
            <Icon icon={AlertIcon} size={24} />
          </span>
        ) : null}
        <h2 className="tr-dialog__title" id={titleId}>
          {title}
        </h2>
        {hasDescription ? (
          <p className="tr-dialog__desc" id={describedId}>
            {description}
          </p>
        ) : null}
        {hasBody ? (
          <div className="tr-dialog__body" id={hasDescription ? undefined : describedId}>
            {children}
          </div>
        ) : null}
        <div className="tr-dialog__actions">{actions}</div>
      </div>
    </div>
  );
}
