import type { KeyboardEvent } from "react";

import { Select, type SelectProps } from "../ui/Select";

interface FilterSelectProps extends Omit<SelectProps, "onChange"> {
  onValueChange: (value: string) => void;
}

const OPENERS = new Set(["Enter", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"]);

// On Windows an arrow key on a closed select chooses at once, which would load
// the page again for each option passed on the way.
function openList(event: KeyboardEvent<HTMLSelectElement>) {
  if (!OPENERS.has(event.key) || !("showPicker" in event.currentTarget)) return;
  event.preventDefault();
  event.currentTarget.showPicker();
}

export function FilterSelect({ onValueChange, ...rest }: FilterSelectProps) {
  return <Select {...rest} onChange={(e) => onValueChange(e.target.value)} onKeyDown={openList} />;
}
