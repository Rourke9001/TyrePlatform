import { useState } from "react";

import { Button } from "../Button";
import { ChoiceChips } from "../ChoiceChips";
import { Field } from "../Field";
import { Select } from "../Select";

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

const yards = [
  { value: "north", label: "North yard" },
  { value: "south", label: "South yard" },
];

export function LostChoiceDemo() {
  const [yard, setYard] = useState("north");
  const [listed, setListed] = useState(yards);
  return (
    <>
      <Field label="Yard, which may leave the list">
        <Select options={listed} value={yard} onChange={(e) => setYard(e.target.value)} />
      </Field>
      <Button onClick={() => setListed(listed.length > 1 ? yards.slice(1) : yards)}>
        {listed.length > 1 ? "Take North yard off the list" : "Put North yard back"}
      </Button>
    </>
  );
}
