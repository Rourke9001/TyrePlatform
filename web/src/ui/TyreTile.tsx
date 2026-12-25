import type { HTMLAttributes } from "react";

import type { Condition } from "./condition";
import { cx } from "./cx";
import { Icon, type IconGlyph } from "./Icon";
import { AlertIcon } from "./icons/Alert";
import { CheckIcon } from "./icons/Check";
import { CriticalIcon } from "./icons/Critical";
import { MinusIcon } from "./icons/Minus";
import { UnreadIcon } from "./icons/Unread";
import "./TyreTile.css";

const TONE: Record<Condition, string> = {
  ok: "ok",
  near: "warn",
  limit: "critical",
  unread: "unread",
  nospare: "neutral",
};

const GLYPH: Record<Condition, IconGlyph> = {
  ok: CheckIcon,
  near: AlertIcon,
  limit: CriticalIcon,
  unread: UnreadIcon,
  nospare: MinusIcon,
};

export interface TyreTileProps extends Omit<HTMLAttributes<HTMLElement>, "children" | "onClick"> {
  numberText: string;
  valueText?: string;
  badgeText?: string;
  condition?: Condition;
  ariaLabel?: string;
  selected?: boolean;
  active?: boolean;
  empty?: boolean;
  onClick?: () => void;
}

export function TyreTile({
  numberText,
  valueText,
  badgeText,
  condition,
  ariaLabel,
  selected,
  active,
  empty,
  onClick,
  className,
  ...rest
}: TyreTileProps) {
  const tone = empty ? "empty" : condition ? TONE[condition] : "neutral";
  const name = ariaLabel ?? rest["aria-label"];
  const hidden = name ? true : undefined;
  const content = (
    <>
      <span className="tr-tile__top" aria-hidden={hidden}>
        <span>{numberText}</span>
        {condition && !empty ? <Icon icon={GLYPH[condition]} size={16} /> : null}
      </span>
      {valueText ? (
        <span className="tr-tile__val" aria-hidden={hidden}>
          {valueText}
        </span>
      ) : null}
      {badgeText ? (
        <span className="tr-tile__sub" aria-hidden={hidden}>
          {badgeText}
        </span>
      ) : null}
    </>
  );
  const shared = {
    ...rest,
    className: cx("tr-tile", `tr-tile--${tone}`, className),
    "aria-label": name,
    "data-active": active ? "true" : undefined,
  };
  if (!onClick || empty) {
    return (
      <div {...shared} role={rest.role ?? (name ? "img" : undefined)} data-static="true">
        {content}
      </div>
    );
  }
  return (
    <button
      {...shared}
      type="button"
      aria-pressed={selected ?? rest["aria-pressed"]}
      onClick={onClick}
    >
      {content}
    </button>
  );
}
