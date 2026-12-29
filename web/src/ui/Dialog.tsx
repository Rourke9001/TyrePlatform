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
import "./Dialog.css";

export interface DialogProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  actions: ReactNode;
  returnTo?: RefObject<HTMLElement | SVGElement | null>;
}

export function Dialog({
  open,
  onClose,
  title,
  description,
  children,
  actions,
  returnTo,
  className,
  ...rest
}: DialogProps) {
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const describedId = useId();
  useFocusTrap(panel, open, onClose, returnTo);
  if (!open) return null;
  const drawn = (node: ReactNode) => Children.toArray(node).some((child) => child !== "");
  const hasDescription = drawn(description);
  const hasBody = drawn(children);
  const described = hasDescription || hasBody;
  return (
    <div className="tr-dialog__scrim">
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
        <div className="tr-dialog__notice" />
      </div>
    </div>
  );
}
