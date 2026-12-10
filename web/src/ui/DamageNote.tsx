import { useId, type HTMLAttributes } from "react";

import { ChoiceChips } from "./ChoiceChips";
import { cx } from "./cx";
import { TextArea } from "./TextArea";
import "./DamageNote.css";

export interface DamageType {
  value: string;
  label: string;
}

export interface DamageNoteProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  // FR-INS-024: the damage types are tenant configuration; the component
  // brings none of its own.
  types: readonly DamageType[];
  type: string | null;
  // Null when the chosen type is tapped again: that removes the damage
  // (U287 item 4(b)).
  onTypeChange: (value: string | null) => void;
  note: string;
  onNoteChange: (value: string) => void;
}

// A driver control by design (TYRE-152, TYRE-448), so every control in it is
// the glove target. Capture's tyre sheet renders it (TYRE-448).
export function DamageNote({
  types,
  type,
  onTypeChange,
  note,
  onNoteChange,
  className,
  ...rest
}: DamageNoteProps) {
  const id = useId();
  return (
    <div {...rest} className={cx("tr-damage", className)}>
      <span className="tr-damage__label">Damage</span>
      <ChoiceChips
        label="Damage type"
        size="glove"
        options={types}
        value={type}
        onChange={(v) => onTypeChange(v === type ? null : v)}
      />
      {/* The note belongs to a type, so it shows once one is chosen (U287 item 4(b)). */}
      {type !== null ? (
        <>
          <label className="tr-damage__label" htmlFor={`${id}-note`}>
            Note <span className="tr-damage__optional">(optional)</span>
          </label>
          <TextArea
            id={`${id}-note`}
            size="glove"
            rows={2}
            value={note}
            onChange={(e) => onNoteChange(e.currentTarget.value)}
            placeholder="Where it is and how big"
          />
        </>
      ) : null}
    </div>
  );
}
