import { useState } from "react";
import { useCan } from "../auth/actorContext";
import { fleetTyresFitted, unitTyresFitted } from "../fleet/tyresFitted.view";
import { Load } from "../office/Load";
import { theProgress, theUnits } from "../office/reads";
import { Button } from "../ui/Button";
import { Card } from "../ui/Card";
import { EmptyState } from "../ui/EmptyState";
import { ListRow } from "../ui/ListRow";
import { TruckIcon } from "../ui/icons/Truck";
import { PageHeader } from "../ui/PageHeader";
import { SearchInput } from "../ui/SearchInput";
import { searchVehicles } from "./vehicleSearch";
import "./dashboard.css";

export function VehicleList() {
  const [query, setQuery] = useState("");
  const canManage = useCan("ManageAssets");
  return (
    <section className="unit-list" aria-labelledby="vehicles-heading">
      <PageHeader
        title="Units"
        headingId="vehicles-heading"
        actions={
          <SearchInput
            className="unit-search"
            label="Search units by fleet number or registration"
            placeholder="Search fleet number or registration"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        }
      />

      <Load of={theProgress()} beside>
        {(progress) => {
          const line = progress && fleetTyresFitted(progress);
          return line && <p className="vehicles-fitted">{line}</p>;
        }}
      </Load>
      <Load of={theUnits()}>
        {(units) =>
          units.length === 0 ? (
            <EmptyState
              kind="nothing yet"
              icon={TruckIcon}
              title="No units yet"
              headingLevel={2}
              action={canManage && <Button to="/admin/units/new">Add a unit</Button>}
            >
              {!canManage && "Ask someone who manages assets to add the first one."}
            </EmptyState>
          ) : (
            <VehicleRows
              query={query}
              onClear={() => setQuery("")}
              rows={searchVehicles(units, query)}
              total={units.length}
            />
          )
        }
      </Load>
    </section>
  );
}

function VehicleRows({
  rows,
  total,
  query,
  onClear,
}: {
  rows: ReturnType<typeof searchVehicles>;
  total: number;
  query: string;
  onClear: () => void;
}) {
  if (rows.length === 0) {
    return (
      <EmptyState
        kind="nothing matches"
        hiding={[`"${query.trim()}"`]}
        onClear={onClear}
        headingLevel={2}
      />
    );
  }
  return (
    <>
      <p className="vehicles-count">
        {rows.length === total ? `${total} units` : `${rows.length} of ${total} units`}
      </p>
      <Card padding="none">
        <ul className="tr-list vehicle-rows">
          {rows.map((v) => (
            <li key={v.id}>
              <ListRow
                to={`/fleet/units/${v.id}`}
                title={v.fleetNumber}
                meta={v.registration ?? "No registration"}
                trailing={unitTyresFitted(v.tyresFitted, v.positionsExpected)}
              />
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}
