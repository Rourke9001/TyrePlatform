import type { CSSProperties, HTMLAttributes, ReactNode } from "react";

import { TREAD_POSITIONS, type DiagramSide } from "../domain/side";
import { cx } from "./cx";
import type { Condition } from "./condition";
import { Icon } from "./Icon";
import { ArrowDownIcon } from "./icons/ArrowDown";
import "./TreadReadings.css";

export interface TreadPressure {
  value: string;
  caption: string;
  unitText?: string;
  ariaLabel?: string;
  active?: boolean;
  onSelect?: () => void;
}

export interface TreadReadingsProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  "children" | "onSelect"
> {
  readings: readonly string[];
  governingIndex: number | null;
  activeIndex?: number;
  onSelect?: (index: number) => void;
  cellLabel?: (index: number, count: number) => string;
  unitText?: string;
  pressure?: TreadPressure;
  naming?: "numbered" | "named";
  side?: DiagramSide;
  condition?: Condition;
  governingText?: string;
  size?: "md" | "lg";
  needsReading?: { index: number; replayCount: number };
}

const defaultCellLabel = (i: number, n: number) => `Tread reading ${i + 1} of ${n}`;

const PILL_TONE: Partial<Record<Condition, string>> = {
  ok: "ok",
  near: "warn",
  limit: "critical",
};

const TREAD_NAME = { OUTER: "Outer", CENTRE: "Centre", INNER: "Inner" } as const;

function cellNames(count: number, naming: "numbered" | "named", side?: DiagramSide): string[] {
  if (naming === "named" && side && count === TREAD_POSITIONS[side].length) {
    return TREAD_POSITIONS[side].map((position) => TREAD_NAME[position]);
  }
  return Array.from({ length: count }, (_, i) => String(i + 1));
}

interface CellProps {
  name: string;
  value: string;
  unitText?: string;
  label?: string;
  active: boolean;
  governing: boolean;
  needs?: "a" | "b";
  pill?: ReactNode;
  onClick?: () => void;
}

function Cell({
  name,
  value,
  unitText,
  label,
  active,
  governing,
  needs,
  pill,
  onClick,
}: CellProps) {
  const hidden = label ? true : undefined;
  const body = (
    <>
      {pill}
      <span className="tr-tread__name" aria-hidden={hidden}>
        {name}
      </span>
      <span
        className="tr-tread__val"
        aria-hidden={hidden}
        data-long={value.length > 4 ? "true" : undefined}
      >
        {value === "" ? "–" : value}
      </span>
      {unitText ? (
        <span className="tr-tread__unit" aria-hidden={hidden}>
          {unitText}
        </span>
      ) : null}
    </>
  );
  const shared = {
    className: "tr-tread__cell",
    "data-empty": value === "" ? "true" : undefined,
    "data-governing": governing ? "true" : undefined,
    "data-needs": needs,
    "aria-current": active ? ("true" as const) : undefined,
  };
  if (!onClick) return <div {...shared}>{body}</div>;
  return (
    <button {...shared} type="button" aria-label={label} onClick={onClick}>
      {body}
    </button>
  );
}

export function TreadReadings({
  readings,
  governingIndex,
  activeIndex,
  onSelect,
  cellLabel = defaultCellLabel,
  unitText,
  pressure,
  naming = "numbered",
  side,
  condition,
  governingText,
  size = "md",
  needsReading,
  className,
  ...rest
}: TreadReadingsProps) {
  const n = readings.length;
  const cells = n + (pressure ? 1 : 0);
  const names = cellNames(n, naming, side);
  const tone = condition ? PILL_TONE[condition] : undefined;
  const needsOf = (i: number) =>
    needsReading?.index === i ? (needsReading.replayCount % 2 === 0 ? "a" : "b") : undefined;
  const needsName =
    needsReading === undefined
      ? null
      : needsReading.index < n
        ? cellLabel(needsReading.index, n)
        : (pressure?.ariaLabel ?? pressure?.caption ?? "Pressure");
  const pill = (
    <span
      className={cx("tr-tread__low", tone && `tr-tread__low--${tone}`)}
      aria-hidden={onSelect ? true : undefined}
    >
      {governingText ?? <Icon icon={ArrowDownIcon} size={14} />}
    </span>
  );
  return (
    <div
      {...rest}
      className={cx(
        "tr-tread",
        size === "lg" && cells <= 4 && "tr-tread--lg",
        cells > 4 && "tr-tread--dense",
        className,
      )}
    >
      {naming === "named" && side ? (
        <div className="tr-tread__axis" aria-hidden="true">
          <span>{side === "left" ? "Outside" : "Vehicle centre"}</span>
          <span>{side === "left" ? "Vehicle centre" : "Outside"}</span>
        </div>
      ) : null}
      <div className="tr-tread__cells" style={{ "--tr-cells": cells } as CSSProperties}>
        {readings.map((value, i) => (
          <Cell
            key={i}
            name={names[i]}
            value={value}
            unitText={unitText}
            label={onSelect ? cellLabel(i, n) : undefined}
            active={activeIndex === i}
            governing={governingIndex === i}
            needs={needsOf(i)}
            pill={governingIndex === i ? pill : undefined}
            onClick={onSelect ? () => onSelect(i) : undefined}
          />
        ))}
        {pressure ? (
          <Cell
            name={pressure.caption}
            value={pressure.value}
            unitText={pressure.unitText}
            label={pressure.onSelect ? (pressure.ariaLabel ?? pressure.caption) : undefined}
            active={pressure.active ?? false}
            governing={false}
            needs={needsOf(n)}
            onClick={pressure.onSelect}
          />
        ) : null}
      </div>
      {onSelect ? (
        <p className="tr-vh" aria-live="polite">
          {needsName === null ? null : (
            <span key={needsReading?.replayCount}>{needsName} is empty.</span>
          )}
        </p>
      ) : null}
    </div>
  );
}
