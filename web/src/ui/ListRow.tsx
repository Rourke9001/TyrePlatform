import type { HTMLAttributes, ReactNode } from "react";
import { Link } from "react-router";

import { cx } from "./cx";
import { Icon } from "./Icon";
import { ChevronRightIcon } from "./icons/ChevronRight";
import "./ListRow.css";

export interface ListRowProps extends Omit<HTMLAttributes<HTMLElement>, "title" | "onClick"> {
  title?: ReactNode;
  meta?: ReactNode;
  // Drawn in the tile on the left.
  icon?: ReactNode;
  // Any node on the left, without the tile.
  leading?: ReactNode;
  // A badge or figure on the right.
  trailing?: ReactNode;
  to?: string;
  onClick?: () => void;
  // A row with onClick that cannot act now, greyed as a disabled Button is.
  disabled?: boolean;
  // The row's whole text in place of title and meta, so a link's name is one
  // string a page and its tests match whole.
  children?: ReactNode;
}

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
