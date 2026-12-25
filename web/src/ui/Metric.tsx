import { useId, type HTMLAttributes, type ReactNode } from "react";
import { Link } from "react-router";

import { cx } from "./cx";
import { Icon } from "./Icon";
import { ChevronRightIcon } from "./icons/ChevronRight";
import "./Metric.css";

export interface MetricProps extends Omit<HTMLAttributes<HTMLElement>, "children"> {
  label: ReactNode;
  value: ReactNode;
  unit?: ReactNode;
  icon?: ReactNode;
  tone?: "default" | "critical" | "warning" | "ok";
  detail?: ReactNode;
  size?: "md" | "hero";
  headingLevel?: 2 | 3;
  link?: { to: string; label: string };
  children?: ReactNode;
}

export function Metric({
  label,
  value,
  unit,
  icon,
  tone = "default",
  detail,
  size = "md",
  headingLevel = 3,
  link,
  className,
  children,
  ...rest
}: MetricProps) {
  const labelId = useId();
  const Heading = headingLevel === 2 ? "h2" : "h3";
  return (
    <article
      className={cx(
        "tr-metric",
        tone !== "default" && `tr-metric--${tone}`,
        size === "hero" && "tr-metric--hero",
        className,
      )}
      aria-labelledby={labelId}
      {...rest}
    >
      <Heading id={labelId} className="tr-metric__label">
        {icon ? (
          <span className="tr-metric__icon" aria-hidden="true">
            {icon}
          </span>
        ) : null}
        {label}
      </Heading>
      <p className="tr-metric__value">
        <span className="tr-metric__figure">{value}</span>
        {unit ? <span className="tr-metric__unit">{unit}</span> : null}
      </p>
      {detail ? <div className="tr-metric__detail">{detail}</div> : null}
      {children ? <div className="tr-metric__foot">{children}</div> : null}
      {link ? (
        <Link className="tr-metric__link" to={link.to}>
          {link.label}
          <Icon icon={ChevronRightIcon} size={18} />
        </Link>
      ) : null}
    </article>
  );
}
