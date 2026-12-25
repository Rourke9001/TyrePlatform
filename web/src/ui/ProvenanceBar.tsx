import type { HTMLAttributes, ReactNode } from "react";

import { formatCount } from "../format/numbers";
import { cx } from "./cx";
import "./ProvenanceBar.css";

export type ProvenanceKey = "actual" | "audit" | "estimated" | "unvalued";

export interface ProvenanceSegment {
  key: ProvenanceKey;
  label: string;
  count: number;
}

export interface ProvenanceBarProps extends HTMLAttributes<HTMLElement> {
  segments: ProvenanceSegment[];
  caption: string;
  empty?: ReactNode;
}

export function ProvenanceBar({
  segments,
  caption,
  empty = "No tyres to split.",
  className,
  ...rest
}: ProvenanceBarProps) {
  const total = segments.reduce((sum, s) => sum + s.count, 0);
  if (total === 0) {
    return (
      <p className={cx("tr-prov__empty", className)} {...rest}>
        {empty}
      </p>
    );
  }
  const name = `${caption}: ${segments.map((s) => `${s.label} ${formatCount(s.count)}`).join(", ")}`;
  return (
    <figure className={cx("tr-prov", className)} {...rest}>
      <div className="tr-prov__bar" role="img" aria-label={name}>
        {segments
          .filter((s) => s.count > 0)
          .map((s) => (
            <span
              key={s.key}
              className={`tr-prov__seg tr-prov__seg--${s.key}`}
              data-segment={s.key}
              style={{ flexGrow: s.count }}
            />
          ))}
      </div>
      <ul className="tr-prov__legend" aria-hidden="true">
        {segments.map((s) => (
          <li key={s.key}>
            <span className={`tr-prov__key tr-prov__seg--${s.key}`} />
            {s.label} <b>{formatCount(s.count)}</b>
          </li>
        ))}
      </ul>
    </figure>
  );
}
