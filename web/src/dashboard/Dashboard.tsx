import { useSearchParams } from "react-router";

import type { DashboardParams } from "../api/dashboard";
import { useActor } from "../auth/actorContext";
import { absenceLabel } from "../domain/vocabulary";
import { Load } from "../office/Load";
import { firstPageReads, theDashboard, theDepots } from "../office/reads";
import { useTenantInstant } from "../time/tenantTime";
import { EmptyState } from "../ui/EmptyState";
import { TyreIcon } from "../ui/icons/Tyre";
import { PageHeader } from "../ui/PageHeader";
import { dashboardLede } from "./dashboard.view";
import { DashboardFilters } from "./DashboardFilters";
import { DashboardPanels } from "./DashboardPanels";
import { DashboardTiles } from "./DashboardTiles";
import { nameOfDepot, readDashboardParams, writeDashboardParams } from "./dashboardParams";
import { Refresh } from "./Refresh";
import { ValueAtRiskHero } from "./ValueAtRiskHero";
import "./analytics.css";

export default function Dashboard() {
  const [search, setSearch] = useSearchParams();
  const params = readDashboardParams(search);
  const actor = useActor();
  const formatInstant = useTenantInstant();
  const dashboard = theDashboard(params);
  const show = (next: DashboardParams) => setSearch(writeDashboardParams(next));

  return (
    <Load of={theDepots()} beside quietWhileLoading>
      {(depots, { asking }) => (
        <div className="dashboard">
          <PageHeader
            title="Dashboard"
            description={
              <Load of={dashboard} beside quietWhileLoading>
                {(body) => body && dashboardLede(body, actor?.timezone, formatInstant)}
              </Load>
            }
          />
          <DashboardFilters
            params={params}
            depots={depots}
            askingDepots={asking}
            onChange={show}
            refresh={<Refresh of={dashboard} keys={firstPageReads()} />}
          />
          <Load of={theDepots()} beside>
            {() => null}
          </Load>
          <Load of={dashboard}>
            {(body) => (
              <div className="overview-grid">
                <ValueAtRiskHero
                  valueAtRisk={body.valueAtRisk}
                  belowThreshold={body.belowThreshold}
                  moneyVisible={body.moneyVisible}
                  depot={params.depot}
                />
                <DashboardTiles body={body} depot={params.depot} />
                <DashboardPanels
                  body={body}
                  params={params}
                  depotName={nameOfDepot(depots, params.depot)}
                  onChange={show}
                  canClearDepotFilter={params.depot !== undefined && actor?.scope === "TENANT"}
                />
                {body.estate.tyreCount === 0 && (
                  <EmptyState
                    kind="nothing yet"
                    icon={TyreIcon}
                    title={absenceLabel("noTyres")}
                    headingLevel={2}
                    className="overview-wide"
                  >
                    {absenceLabel("noTyresBody")}
                  </EmptyState>
                )}
              </div>
            )}
          </Load>
        </div>
      )}
    </Load>
  );
}
