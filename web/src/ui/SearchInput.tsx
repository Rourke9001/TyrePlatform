import type { InputHTMLAttributes } from "react";

import { cx } from "./cx";
import { Icon } from "./Icon";
import { SearchIcon } from "./icons/Search";
import "./TextInput.css";
import "./SearchInput.css";

export interface SearchInputProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "size" | "type"
> {
  label: string;
  size?: "md" | "glove";
  landmark?: boolean;
}

export function SearchInput({
  label,
  size = "md",
  landmark = false,
  className,
  ...rest
}: SearchInputProps) {
  return (
    <div
      className={cx("tr-input", size === "glove" && "tr-input--glove", className)}
      role={landmark ? "search" : undefined}
    >
      <Icon icon={SearchIcon} size={20} className="tr-input__lead" />
      <input {...rest} type="search" aria-label={label} />
    </div>
  );
}
