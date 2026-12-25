import { useRef, type HTMLAttributes, type KeyboardEvent } from "react";

import { formatCount } from "../format/numbers";
import { cx } from "./cx";
import "./Tabs.css";

export interface TabItem {
  value: string;
  label: string;
  id: string;
  panelId: string;
  count?: number;
  critical?: boolean;
}

export interface TabsProps extends Omit<HTMLAttributes<HTMLDivElement>, "onChange"> {
  label: string;
  items: TabItem[];
  value: string;
  onChange: (value: string) => void;
}

const MOVES: Partial<Record<string, (at: number, last: number) => number>> = {
  ArrowRight: (at, last) => (at === last ? 0 : at + 1),
  ArrowLeft: (at, last) => (at === 0 ? last : at - 1),
  Home: () => 0,
  End: (_at, last) => last,
};

export function Tabs({
  label,
  items,
  value,
  onChange,
  onKeyDown: callerKeyDown,
  className,
  ...rest
}: TabsProps) {
  const list = useRef<HTMLDivElement>(null);
  const stop = Math.max(
    items.findIndex((t) => t.value === value),
    0,
  );
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    callerKeyDown?.(event);
    if (event.defaultPrevented) return;
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const move = MOVES[event.key];
    if (move === undefined || items.length === 0) return;
    event.preventDefault();
    const next = items[move(stop, items.length - 1)];
    onChange(next.value);
    list.current?.querySelector<HTMLElement>(`[data-tab="${CSS.escape(next.value)}"]`)?.focus();
  };
  return (
    <div
      ref={list}
      role="tablist"
      aria-label={label}
      className={cx("tr-tabs", className)}
      {...rest}
      onKeyDown={onKeyDown}
    >
      {items.map((t, i) => {
        const selected = t.value === value;
        return (
          <button
            key={t.value}
            type="button"
            role="tab"
            id={t.id}
            aria-controls={t.panelId}
            aria-selected={selected}
            tabIndex={i === stop ? 0 : -1}
            data-tab={t.value}
            className="tr-tab"
            onClick={() => onChange(t.value)}
          >
            {t.label}
            {t.count !== undefined ? (
              <>
                {" "}
                <span
                  className={cx(
                    "tr-tab__count",
                    t.critical && t.count > 0 && "tr-tab__count--critical",
                  )}
                >
                  {formatCount(t.count)}
                </span>
              </>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
