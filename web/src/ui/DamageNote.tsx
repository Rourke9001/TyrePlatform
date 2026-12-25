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
  types: readonly DamageType[];
  type: string | null;
  onTypeChange: (value: string | null) => void;
  note: string;
  onNoteChange: (value: string) => void;
}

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
