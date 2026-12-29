import { Link } from "react-router";

import type { FleetFitment } from "../api/units";
import { useCan } from "../auth/actorContext";
import { formatCount } from "../format/numbers";
import { Load } from "../office/Load";
import { theFitments } from "../office/reads";
import { useTenantDate } from "../time/tenantTime";
import { Button } from "../ui/Button";
import { Card } from "../ui/Card";
import { TableScroll } from "../ui/DataTable";
import { EmptyState } from "../ui/EmptyState";
import { TyreIcon } from "../ui/icons/Tyre";
import { PageHeader } from "../ui/PageHeader";
import "./fleet.css";

export function FitmentList() {
  return (
    <section aria-labelledby="fitments-heading" className="fleet-page tr-stack">
      <PageHeader title="Fitments" headingId="fitments-heading" />
      <Load of={theFitments()}>
        {(fitments) => (fitments.length === 0 ? <NoneFitted /> : <Fitments rows={fitments} />)}
      </Load>
    </section>
  );
}

function NoneFitted() {
  const canFit = useCan("ManageAssets");
  return (
    <EmptyState
      kind="nothing yet"
      icon={TyreIcon}
      title="No tyres fitted yet"
      headingLevel={2}
      action={canFit && <Button to="/fleet">Go to Units</Button>}
    >
      {canFit
        ? "Fit a tyre on the page of its unit."
        : "Ask someone who manages assets to fit the first one."}
    </EmptyState>
  );
}

function Fitments({ rows }: { rows: FleetFitment[] }) {
  const asDate = useTenantDate();
  return (
    <Card padding="none">
      <TableScroll label="Fitments table">
        <table className="fleet-table">
          <thead>
            <tr>
              <th scope="col">Unit</th>
              <th scope="col">Position</th>
              <th scope="col">Tyre</th>
              <th scope="col">Fitted on</th>
              <th scope="col" data-align="right">
                Days fitted
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((f) => (
              <tr key={f.fitmentId}>
                <th scope="row" data-mono="true">
                  <Link to={`/fleet/units/${f.vehicleId}`}>{f.fleetNumber}</Link>
                </th>
                <td data-mono="true">{f.positionCode}</td>
                <td data-mono="true">{f.displayCode}</td>
                <td data-nowrap="true">{asDate(f.fittedAt)}</td>
                <td data-align="right" data-mono="true">
                  {formatCount(f.daysFitted)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
    </Card>
  );
}
