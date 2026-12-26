import type { InputHTMLAttributes, ReactNode } from "react";

import { cx } from "./cx";
import "./TextInput.css";

export interface TextInputProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "size" | "prefix"
> {
  prefix?: ReactNode;
  suffix?: ReactNode;
  size?: "md" | "glove";
  mono?: boolean;
}

export function TextInput({
  prefix,
  suffix,
  size = "md",
  mono,
  className,
  ...rest
}: TextInputProps) {
  const invalid = rest["aria-invalid"] !== undefined && String(rest["aria-invalid"]) !== "false";
  return (
    <div
      className={cx(
        "tr-input",
        size === "glove" && "tr-input--glove",
        mono && "tr-input--mono",
        className,
      )}
      data-invalid={invalid ? "true" : undefined}
    >
      {prefix ? <span className="tr-input__affix">{prefix}</span> : null}
      <input {...rest} />
      {suffix ? <span className="tr-input__affix">{suffix}</span> : null}
    </div>
  );
}
