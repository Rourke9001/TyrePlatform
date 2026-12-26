import type { ComponentType, SVGProps } from "react";

import { cx } from "./cx";
import "./Icon.css";

export type IconGlyph = ComponentType;

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, "children"> {
  icon: IconGlyph;
  size?: number;
  label?: string;
}

export function Icon({ icon: Glyph, size = 20, label, className, ...rest }: IconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={label ? "img" : undefined}
      aria-hidden={label ? undefined : true}
      aria-label={label}
      {...rest}
      className={cx("tr-icon", className)}
    >
      <Glyph />
    </svg>
  );
}
