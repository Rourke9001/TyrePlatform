import type { ButtonHTMLAttributes } from "react";

import { cx } from "./cx";
import { Icon, type IconGlyph } from "./Icon";
import "./IconButton.css";

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  "aria-label"?: never;
  icon: IconGlyph;
  variant?: "ghost" | "secondary";
  size?: "md" | "glove";
}

export function IconButton({
  label,
  icon,
  variant = "ghost",
  size = "md",
  className,
  type = "button",
  ...rest
}: IconButtonProps) {
  return (
    <button
      title={label}
      {...rest}
      aria-label={label}
      type={type}
      className={cx(
        "tr-iconbtn",
        variant !== "ghost" && `tr-iconbtn--${variant}`,
        size === "glove" && "tr-iconbtn--glove",
        className,
      )}
    >
      <Icon icon={icon} size={size === "glove" ? 24 : 20} />
    </button>
  );
}
