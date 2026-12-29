import type { ReactNode } from "react";

export function FilterBar({ children, refresh }: { children?: ReactNode; refresh: ReactNode }) {
  return (
    <div className="list-filters" role="group" aria-label="Filters">
      <div className="list-filters__controls">{children}</div>
      {refresh}
    </div>
  );
}
