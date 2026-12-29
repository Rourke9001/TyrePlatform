import { useState, type SelectHTMLAttributes } from "react";

import { cx } from "./cx";
import { Icon } from "./Icon";
import { ChevronDownIcon } from "./icons/ChevronDown";
import "./TextInput.css";
import "./Select.css";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps extends Omit<SelectHTMLAttributes<HTMLSelectElement>, "size"> {
  options: readonly SelectOption[];
  placeholder?: string;
  size?: "md" | "glove";
}

export function Select({ options, placeholder, size = "md", className, ...rest }: SelectProps) {
  const invalid = rest["aria-invalid"] !== undefined && String(rest["aria-invalid"]) !== "false";
  const { value } = rest;
  const listed = options.find((o) => o.value === value);
  const [last, setLast] = useState(listed);
  if (listed && (listed.value !== last?.value || listed.label !== last.label)) setLast(listed);
  const hasLeft = value !== undefined && value !== "" && !listed;
  return (
    <div
      className={cx(
        "tr-input",
        "tr-input--select",
        size === "glove" && "tr-input--glove",
        className,
      )}
      data-invalid={invalid ? "true" : undefined}
    >
      <select {...rest}>
        {placeholder ? (
          <option value="" disabled>
            {placeholder}
          </option>
        ) : null}
        {options.map((o) => (
          <option key={o.value} value={o.value} disabled={o.disabled}>
            {o.label}
          </option>
        ))}
        {hasLeft ? (
          <option value={value}>
            {last?.value === value ? `${last.label} (no longer listed)` : "Not listed"}
          </option>
        ) : null}
      </select>
      <Icon icon={ChevronDownIcon} size={18} className="tr-input__chev" />
    </div>
  );
}
