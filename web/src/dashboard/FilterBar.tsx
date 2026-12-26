import type { ReactNode } from "react";

import { Button } from "../ui/Button";
import { RefreshIcon } from "../ui/icons/Refresh";

interface FilterBarProps {
  children?: ReactNode;
  onRefresh: () => void;
  refreshing: boolean;
}

export function FilterBar({ children, onRefresh, refreshing }: FilterBarProps) {
  return (
    <div className="list-filters" role="group" aria-label="Filters">
      <div className="list-filters__controls">{children}</div>
      <Button variant="secondary" icon={RefreshIcon} loading={refreshing} onClick={onRefresh}>
        {refreshing ? "Refreshing" : "Refresh"}
      </Button>
      <span role="status" className="tr-vh">
        {refreshing ? "Refreshing" : ""}
      </span>
    </div>
  );
}
