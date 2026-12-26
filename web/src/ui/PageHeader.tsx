import type { HTMLAttributes, ReactNode, RefObject } from "react";
import { Link } from "react-router";

import { cx } from "./cx";
import { Icon } from "./Icon";
import { ChevronLeftIcon } from "./icons/ChevronLeft";
import "./PageHeader.css";

export interface PageHeaderProps extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  title: ReactNode;
  headingId?: string;
  eyebrow?: ReactNode;
  description?: ReactNode;
  back?: { label: string; to: string };
  actions?: ReactNode;
  headingRef?: RefObject<HTMLHeadingElement | null>;
}

export function PageHeader({
  title,
  headingId,
  eyebrow,
  description,
  back,
  actions,
  headingRef,
  className,
  ...rest
}: PageHeaderProps) {
  return (
    <div className={cx("tr-pagehead", className)} {...rest}>
      <div className="tr-pagehead__text">
        {back ? (
          <Link className="tr-pagehead__back" to={back.to}>
            <Icon icon={ChevronLeftIcon} size={18} />
            {back.label}
          </Link>
        ) : null}
        {eyebrow ? <span className="tr-pagehead__eyebrow">{eyebrow}</span> : null}
        <h1
          id={headingId}
          ref={headingRef}
          tabIndex={headingRef === undefined ? undefined : -1}
          className="tr-pagehead__title"
        >
          {title}
        </h1>
        {description ? <p className="tr-pagehead__desc">{description}</p> : null}
      </div>
      {actions ? <div className="tr-pagehead__actions">{actions}</div> : null}
    </div>
  );
}
