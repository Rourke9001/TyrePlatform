import type { HTMLAttributes, ReactNode } from "react";

import { cx } from "./cx";
import { Icon, type IconGlyph } from "./Icon";
import { AlertIcon } from "./icons/Alert";
import { CheckIcon } from "./icons/Check";
import { CriticalIcon } from "./icons/Critical";
import { InfoIcon } from "./icons/Info";
import "./Banner.css";

type Tone = "info" | "warning" | "critical" | "success";

const ICON: Record<Tone, IconGlyph> = {
  info: InfoIcon,
  warning: AlertIcon,
  critical: CriticalIcon,
  success: CheckIcon,
};

export type BannerProps = Omit<HTMLAttributes<HTMLDivElement>, "title"> & {
  tone?: Tone;
  title: ReactNode;
  children?: ReactNode;
} & ({ action?: ReactNode; actionBelow?: never } | { action: ReactNode; actionBelow: boolean });

export function Banner({
  tone = "info",
  title,
  children,
  action,
  actionBelow,
  className,
  ...rest
}: BannerProps) {
  const {
    role,
    "aria-live": live,
    "aria-labelledby": labelledBy,
    ...root
  } = { role: tone === "critical" || tone === "warning" ? "alert" : "status", ...rest };
  const silent = title === null;
  return (
    <div
      {...root}
      className={silent ? "tr-banner--silent" : cx("tr-banner", `tr-banner--${tone}`, className)}
    >
      {silent ? null : (
        <span className="tr-banner__icon" aria-hidden="true">
          <Icon icon={ICON[tone]} size={18} />
        </span>
      )}
      <div role={role} aria-live={live} aria-labelledby={labelledBy}>
        {silent ? null : <div className="tr-banner__title">{title}</div>}
        {!silent && children ? <div className="tr-banner__body">{children}</div> : null}
      </div>
      {!silent && action ? (
        <div className={cx("tr-banner__action", actionBelow && "tr-banner__action--below")}>
          {action}
        </div>
      ) : null}
    </div>
  );
}
