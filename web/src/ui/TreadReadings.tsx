import type { CSSProperties, HTMLAttributes } from "react";

import { cx } from "./cx";
import "./TreadReadings.css";

export interface TreadPressure {
  value: string;
  caption: string;
  unitText?: string;
  ariaLabel?: string;
  active?: boolean;
  onSelect: () => void;
}

export interface TreadReadingsProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  "children" | "onSelect"
> {
  readings: readonly string[];
  activeIndex?: number;
  onSelect: (index: number) => void;
  unitText?: string;
  pressure?: TreadPressure;
  needsReading?: { index: number; replayCount: number };
}

const cellLabel = (i: number, n: number) => `Tread reading ${i + 1} of ${n}`;

interface CellProps {
  name: string;
  value: string;
  unitText?: string;
  label: string;
  active: boolean;
  needs?: "a" | "b";
  onClick: () => void;
}

function Cell({ name, value, unitText, label, active, needs, onClick }: CellProps) {
  return (
    <button
      className="tr-tread__cell"
      data-empty={value === "" ? "true" : undefined}
      data-needs={needs}
      aria-current={active ? "true" : undefined}
      type="button"
      aria-label={label}
      onClick={onClick}
    >
      <span className="tr-tread__name" aria-hidden="true">
        {name}
      </span>
      <span
        className="tr-tread__val"
        aria-hidden="true"
        data-long={value.length > 4 ? "true" : undefined}
      >
        {value === "" ? "–" : value}
      </span>
      {unitText ? (
        <span className="tr-tread__unit" aria-hidden="true">
          {unitText}
        </span>
      ) : null}
    </button>
  );
}

export function TreadReadings({
  readings,
  activeIndex,
  onSelect,
  unitText,
  pressure,
  needsReading,
  className,
  ...rest
}: TreadReadingsProps) {
  const n = readings.length;
  const cells = n + (pressure ? 1 : 0);
  const needsOf = (i: number) =>
    needsReading?.index === i ? (needsReading.replayCount % 2 === 0 ? "a" : "b") : undefined;
  const needsName =
    needsReading === undefined
      ? null
      : needsReading.index < n
        ? cellLabel(needsReading.index, n)
        : (pressure?.ariaLabel ?? pressure?.caption ?? "Pressure");
  return (
    <div {...rest} className={cx("tr-tread", className)}>
      <div className="tr-tread__cells" style={{ "--tr-cells": cells } as CSSProperties}>
        {readings.map((value, i) => (
          <Cell
            key={i}
            name={String(i + 1)}
            value={value}
            unitText={unitText}
            label={cellLabel(i, n)}
            active={activeIndex === i}
            needs={needsOf(i)}
            onClick={() => onSelect(i)}
          />
        ))}
        {pressure ? (
          <Cell
            name={pressure.caption}
            value={pressure.value}
            unitText={pressure.unitText}
            label={pressure.ariaLabel ?? pressure.caption}
            active={pressure.active ?? false}
            needs={needsOf(n)}
            onClick={pressure.onSelect}
          />
        ) : null}
      </div>
      <p className="tr-vh" aria-live="polite">
        {needsName === null ? null : (
          <span key={needsReading?.replayCount}>{needsName} is empty.</span>
        )}
      </p>
    </div>
  );
}
