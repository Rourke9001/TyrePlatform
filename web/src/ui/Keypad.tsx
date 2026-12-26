import type { HTMLAttributes } from "react";

import { cx } from "./cx";
import { Icon } from "./Icon";
import { BackspaceIcon } from "./icons/Backspace";
import "./Keypad.css";

type KeypadDigit = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9";
export type KeypadKey = KeypadDigit | "delete" | "half" | "go";

export interface KeypadProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  onKey: (key: KeypadKey) => void;
  goLabel: string;
  altKey?: "delete" | "half";
  goTone?: "primary" | "warn";
  goDisabled?: boolean;
}

const DIGITS: readonly KeypadDigit[] = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];

export function Keypad({
  onKey,
  goLabel,
  altKey = "delete",
  goTone = "primary",
  goDisabled,
  className,
  ...rest
}: KeypadProps) {
  return (
    <div
      {...rest}
      className={cx("tr-keypad", className)}
      role={rest.role ?? (rest["aria-label"] ? "group" : undefined)}
    >
      {DIGITS.map((d) => (
        <button key={d} type="button" className="tr-key" onClick={() => onKey(d)}>
          {d}
        </button>
      ))}
      {altKey === "half" ? (
        <button type="button" className="tr-key tr-key--fn" onClick={() => onKey("half")}>
          ½
        </button>
      ) : (
        <button
          type="button"
          className="tr-key tr-key--fn"
          aria-label="Delete"
          onClick={() => onKey("delete")}
        >
          <Icon icon={BackspaceIcon} size={28} className="tr-key__glyph" />
        </button>
      )}
      <button type="button" className="tr-key" onClick={() => onKey("0")}>
        0
      </button>
      <button
        type="button"
        className={cx("tr-key", "tr-key--go", goTone === "warn" && "tr-key--warn")}
        disabled={goDisabled}
        onClick={() => onKey("go")}
      >
        {goLabel}
      </button>
    </div>
  );
}
