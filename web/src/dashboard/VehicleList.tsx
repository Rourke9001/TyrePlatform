import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { fetchOnboardingProgress, fetchVehicles } from "../api/vehicles";
import { getDevTenantId } from "../api/devTenant";
import { useCan } from "../auth/actorContext";
import { fleetTyresFitted, unitTyresFitted } from "../fleet/tyresFitted.view";
import { onboardingProgressKey, vehiclesKey } from "../fleet/unit/queryKeys";
import { Banner } from "../ui/Banner";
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
  const tenantKey = getDevTenantId() ?? "default";
  const vehicles = useQuery({
    queryKey: vehiclesKey(tenantKey),
    queryFn: fetchVehicles,
  });
  const progress = useQuery({
    queryKey: onboardingProgressKey(tenantKey),
    queryFn: fetchOnboardingProgress,
  });
  const fleetLine = progress.isSuccess ? fleetTyresFitted(progress.data) : null;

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

      {vehicles.isPending && (
        <Card padding="none">
          <ul className="tr-list vehicle-rows" aria-hidden="true">
            {[0, 1, 2, 3].map((i) => (
              <li key={i} className="unit-row-skeleton">
                <span />
              </li>
            ))}
          </ul>
        </Card>
      )}

      {vehicles.isError && (
        <Banner
          tone="warning"
          title={<h2 className="unit-list__failure">Units didn't load</h2>}
          action={
            <Button variant="primary" onClick={() => void vehicles.refetch()}>
              Retry
            </Button>
          }
        >
          The server could not be reached. Check your connection, then retry.
        </Banner>
      )}

      {vehicles.isSuccess && vehicles.data.length === 0 && (
        <EmptyState
          kind="nothing yet"
          icon={TruckIcon}
          title="No units yet"
          headingLevel={2}
          action={canManage && <Button to="/admin/units/new">Add a unit</Button>}
        >
          {!canManage && "Ask someone who manages assets to add the first one."}
        </EmptyState>
      )}

      {vehicles.isSuccess && vehicles.data.length > 0 && progress.isError && (
        <p className="vehicles-fitted">
          Tyres fitted could not be loaded.{" "}
          <Button aria-label="Retry tyres fitted" onClick={() => void progress.refetch()}>
            Retry
          </Button>
        </p>
      )}
      {vehicles.isSuccess && vehicles.data.length > 0 && fleetLine !== null && (
        <p className="vehicles-fitted">{fleetLine}</p>
      )}

      {vehicles.isSuccess && vehicles.data.length > 0 && (
        <VehicleRows
          query={query}
          onClear={() => setQuery("")}
          rows={searchVehicles(vehicles.data, query)}
          total={vehicles.data.length}
        />
      )}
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
