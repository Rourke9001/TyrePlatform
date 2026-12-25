import type { HTMLAttributes } from "react";

import { cx } from "./cx";
import "./Skeleton.css";

export interface SkeletonProps extends HTMLAttributes<HTMLDivElement> {
  lines?: number;
  lastWidth?: string;
  height?: number;
  label?: string;
}

export function Skeleton({
  lines = 3,
  lastWidth = "60%",
  height = 14,
  label = "Loading",
  className,
  ...rest
}: SkeletonProps) {
  return (
    <div role="status" aria-busy="true" {...rest} className={cx("tr-skel-lines", className)}>
      <span className="tr-vh">{label}</span>
      {Array.from({ length: lines }, (_, i) => (
        <span
          key={i}
          className="tr-skel"
          aria-hidden="true"
          style={{ height, width: i === lines - 1 ? lastWidth : "100%" }}
        />
      ))}
    </div>
  );
}
