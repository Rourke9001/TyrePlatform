import { useState } from "react";

import { ChoiceChips } from "../ChoiceChips";

const causes = [
  { value: "cut", label: "Cut" },
  { value: "bulge", label: "Bulge" },
  { value: "uneven", label: "Uneven wear" },
  { value: "other", label: "Something else" },
];

export function ChoiceDemo() {
  const [cause, setCause] = useState<string | null>(null);
  return (
    <ChoiceChips label="Damage" options={causes} value={cause} onChange={setCause} size="glove" />
  );
}
