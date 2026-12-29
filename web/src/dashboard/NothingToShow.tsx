import type { ReactNode } from "react";

import type { OnboardingProgress } from "../api/vehicles";
import { useCan } from "../auth/actorContext";
import { Load } from "../office/Load";
import { theProgress } from "../office/reads";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { TyreIcon } from "../ui/icons/Tyre";

function FirstStep({ unitCount }: OnboardingProgress) {
  if (!useCan("ManageAssets")) return null;
  return unitCount === 0 ? (
    <Button to="/admin/units/new">Add a unit</Button>
  ) : (
    <Button to="/fleet/tyres/new">Receive tyres</Button>
  );
}

export function NothingToShow({
  hiding,
  onClear,
  title,
  headingLevel,
  children,
}: {
  hiding: readonly string[];
  onClear: () => void;
  title: string;
  headingLevel?: 2 | 3;
  children: ReactNode;
}) {
  if (hiding.length > 0) {
    return (
      <EmptyState
        kind="nothing matches"
        hiding={hiding}
        onClear={onClear}
        headingLevel={headingLevel}
      />
    );
  }
  return (
    <Load of={theProgress()} beside>
      {(progress) =>
        progress === null ? null : progress.tyresFitted === 0 ? (
          <EmptyState
            kind="nothing yet"
            icon={TyreIcon}
            title="Nothing added yet"
            headingLevel={headingLevel}
            action={<FirstStep {...progress} />}
          >
            No tyre is fitted yet.
          </EmptyState>
        ) : (
          <EmptyState kind="nothing to do" title={title} headingLevel={headingLevel}>
            {children}
          </EmptyState>
        )
      }
    </Load>
  );
}
