import { Fragment, type HTMLAttributes } from "react";

import type { Condition } from "./condition";
import { cx } from "./cx";
import { Icon } from "./Icon";
import { ArrowUpIcon } from "./icons/ArrowUp";
import { LinkIcon } from "./icons/Link";
import { TyreTile } from "./TyreTile";
import "./AxleDiagram.css";

export interface DiagramPosition {
  // Unique across the whole diagram. Two units of one configuration share
  // position ids, so a position id alone is not enough.
  id: string;
  label: string;
  valueText?: string;
  badgeText?: string;
  ariaLabel?: string;
  dataPositionId?: string;
  condition?: Condition;
  stale?: boolean;
  active?: boolean;
  side?: "left" | "right";
}

export interface DiagramAxle {
  id: string;
  ariaLabel?: string;
  label?: string;
  // Left to right, seen from above with the front at the top. Unless every
  // position has a side, the first half is drawn on the left.
  positions: readonly DiagramPosition[];
}

export interface DiagramUnit {
  id: string;
  unitHeading: string;
  description?: string;
  coupled?: boolean;
  axles: readonly DiagramAxle[];
  spares?: readonly DiagramPosition[];
  sparesAriaLabel?: string;
}

export interface AxleDiagramProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  "children" | "onSelect"
> {
  units: readonly DiagramUnit[];
  selectedId?: string | null;
  onSelect?: (position: DiagramPosition, unit: DiagramUnit) => void;
  frontLabel?: string;
  sideLabels?: { left: string; right: string };
  couplingLabel?: string;
  sparesLabel?: string;
}

function splitAxle(positions: readonly DiagramPosition[]) {
  if (positions.length > 0 && positions.every((p) => p.side !== undefined)) {
    return {
      left: positions.filter((p) => p.side === "left"),
      right: positions.filter((p) => p.side === "right"),
    };
  }
  const half = Math.ceil(positions.length / 2);
  return { left: positions.slice(0, half), right: positions.slice(half) };
}

export function AxleDiagram({
  units,
  selectedId,
  onSelect,
  frontLabel,
  sideLabels,
  couplingLabel,
  sparesLabel,
  className,
  ...rest
}: AxleDiagramProps) {
  const tile = (p: DiagramPosition, u: DiagramUnit) => (
    <TyreTile
      key={p.id}
      numberText={p.label}
      valueText={p.valueText}
      badgeText={p.badgeText}
      condition={p.condition}
      stale={p.stale}
      ariaLabel={p.ariaLabel}
      active={p.active}
      selected={selectedId !== undefined ? selectedId === p.id : undefined}
      onClick={onSelect ? () => onSelect(p, u) : undefined}
      data-position-id={p.dataPositionId}
    />
  );
  return (
    <div {...rest} className={cx("tr-axles", className)}>
      {frontLabel ? (
        <div className="tr-axles__front">
          <Icon icon={ArrowUpIcon} size={16} />
          {frontLabel}
        </div>
      ) : null}
      {sideLabels ? (
        <div className="tr-axles__sides" aria-hidden="true">
          <span>{sideLabels.left}</span>
          <span>{sideLabels.right}</span>
        </div>
      ) : null}
      {units.map((u) => (
        <Fragment key={u.id}>
          {u.coupled ? (
            <div className="tr-axles__hitch" aria-hidden="true">
              <Icon icon={LinkIcon} size={16} />
              {couplingLabel}
            </div>
          ) : null}
          <div className="tr-unit">
            <p className="tr-unit__head">
              <span className="tr-unit__name">{u.unitHeading}</span>
              {u.description ? (
                <>
                  {" "}
                  <span className="tr-unit__meta">{u.description}</span>
                </>
              ) : null}
            </p>
            {u.axles.map((a) => {
              const { left, right } = splitAxle(a.positions);
              return (
                <div
                  key={a.id}
                  className="tr-axle"
                  role={a.ariaLabel ? "group" : undefined}
                  aria-label={a.ariaLabel}
                >
                  <div className="tr-axle__side tr-axle__side--left">
                    {left.map((p) => tile(p, u))}
                  </div>
                  <div className="tr-axle__beam">
                    {a.label ? (
                      <span className="tr-axle__label" aria-hidden="true">
                        {a.label}
                      </span>
                    ) : null}
                  </div>
                  <div className="tr-axle__side tr-axle__side--right">
                    {right.map((p) => tile(p, u))}
                  </div>
                </div>
              );
            })}
            {u.spares && u.spares.length > 0 ? (
              <div
                className="tr-spares"
                role={u.sparesAriaLabel ? "group" : undefined}
                aria-label={u.sparesAriaLabel}
              >
                {sparesLabel ? <span className="tr-spares__label">{sparesLabel}</span> : null}
                {u.spares.map((p) => tile(p, u))}
              </div>
            ) : null}
          </div>
        </Fragment>
      ))}
    </div>
  );
}
