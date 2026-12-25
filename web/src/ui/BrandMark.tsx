import type { HTMLAttributes, ReactNode } from "react";

import { cx } from "./cx";
import "./BrandMark.css";

export interface BrandMarkProps extends HTMLAttributes<HTMLSpanElement> {
  name: string;
  logoUrl: string | null;
  showName?: boolean;
  subtitle?: ReactNode;
  onBrand?: boolean;
  size?: "sm" | "md";
}

function monogram(name: string): string {
  const words = name
    .replace(/[^\p{L}\p{N} ]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return "?";
  const chars = words.map((w) => Array.from(w));
  if (words.length === 1) return chars[0].slice(0, 2).join("").toUpperCase();
  return (chars[0][0] + chars[1][0]).toUpperCase();
}

export function BrandMark({
  name,
  logoUrl,
  showName = true,
  subtitle,
  onBrand,
  size = "md",
  className,
  ...rest
}: BrandMarkProps) {
  const hasLogo = Boolean(logoUrl);
  return (
    <span {...rest} className={cx("tr-brandmark", size === "sm" && "tr-brandmark--sm", className)}>
      <span
        className={cx(
          "tr-brandmark__tile",
          hasLogo && "tr-brandmark__tile--logo",
          !hasLogo && onBrand && "tr-brandmark__tile--on-brand",
        )}
        aria-hidden="true"
      >
        {logoUrl ? <img src={logoUrl} alt="" /> : monogram(name)}
      </span>
      {showName ? (
        <span className="tr-brandmark__name">
          {name}
          {subtitle ? <span className="tr-brandmark__sub">{subtitle}</span> : null}
        </span>
      ) : (
        <span className="tr-vh">{name}</span>
      )}
    </span>
  );
}
