import type { HTMLAttributes, ReactNode } from "react";
import { Link } from "react-router";

import { cx } from "./cx";
import { Icon } from "./Icon";
import { ChevronRightIcon } from "./icons/ChevronRight";
import "./ListRow.css";

type RowText =
  | { children: ReactNode; title?: never; meta?: never }
  | { title: ReactNode; meta?: ReactNode; children?: never };

type RowTarget =
  | { to: string; onClick?: never; disabled?: never }
  | { onClick: () => void; disabled?: boolean; to?: never }
  | { to?: never; onClick?: never; disabled?: never };

export type ListRowProps = Omit<HTMLAttributes<HTMLElement>, "title" | "onClick" | "children"> & {
  icon?: ReactNode;
  leading?: ReactNode;
  trailing?: ReactNode;
} & RowText &
  RowTarget;

export function ListRow({
  title,
  meta,
  icon,
  leading,
  trailing,
  to,
  onClick,
  disabled,
  className,
  children,
  ...rest
}: ListRowProps) {
  const target = to !== undefined || onClick !== undefined;
  const body = (
    <>
      {icon ? (
        <span className="tr-row__lead" aria-hidden="true">
          {icon}
        </span>
      ) : null}
      {leading}
      {children !== undefined ? (
        <span className="tr-row__text">{children}</span>
      ) : (
        <span className="tr-row__body">
          <span className="tr-row__title">{title}</span>
          {meta ? <span className="tr-row__meta">{meta}</span> : null}
        </span>
      )}
      {trailing || target ? (
        <span className="tr-row__trail">
          {trailing}
          {target ? <Icon icon={ChevronRightIcon} className="tr-row__chev" /> : null}
        </span>
      ) : null}
    </>
  );
  const classes = cx("tr-row", className);
  if (to !== undefined) {
    return (
      <Link className={classes} to={to} {...rest}>
        {body}
      </Link>
    );
  }
  if (onClick) {
    return (
      <button type="button" className={classes} onClick={onClick} disabled={disabled} {...rest}>
        {body}
      </button>
    );
  }
  return (
    <div className={classes} {...rest}>
      {body}
    </div>
  );
}
