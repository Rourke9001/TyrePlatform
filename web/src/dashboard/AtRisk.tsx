import { Link, useSearchParams } from "react-router";

import { useActor } from "../auth/actorContext";
import { absenceLabel } from "../domain/vocabulary";
import { Load } from "../office/Load";
import { theDepotsFor, theTyresAtRisk } from "../office/reads";
import { useTenantInstant } from "../time/tenantTime";
import { Card } from "../ui/Card";
import { DataTable, type Column } from "../ui/DataTable";
import { Metric } from "../ui/Metric";
import { PageHeader } from "../ui/PageHeader";
import { atRiskClassView, atRiskLede, atRiskRows, type AtRiskRowView } from "./atRisk.view";
import { hidingDepot, nameOfDepot, readDashboardParams } from "./dashboardParams";
import { FilterBar } from "./FilterBar";
import { NothingToShow } from "./NothingToShow";
import { Refresh } from "./Refresh";
import { useMoneyText } from "./useMoneyText";
import "./analytics.css";

export default function AtRisk() {
  const [search, setSearch] = useSearchParams();
  const depot = readDashboardParams(search).depot;
  const actor = useActor();
  const money = useMoneyText();
  const formatInstant = useTenantInstant();
  const list = theTyresAtRisk(depot);
  const depots = theDepotsFor(depot);

  const columns: Column<AtRiskRowView>[] = [
    { key: "code", header: "Tyre", mono: true, nowrap: true, render: (t) => t.code },
    {
      key: "unit",
      header: "Unit",
      nowrap: true,
      render: (t) => <Link to={`/fleet/units/${t.vehicleId}`}>{t.fleetNumber}</Link>,
    },
    { key: "position", header: "Position", mono: true, render: (t) => t.position },
    {
      key: "tread",
      header: "Tread against threshold",
      align: "right",
      mono: true,
      render: (t) => t.tread,
    },
    { key: "source", header: "Tread source", footnote: true, render: (t) => t.source },
    { key: "read", header: "Read at", render: (t) => t.read },
    {
      key: "value",
      header: "Casing value",
      align: "right",
      mono: true,
      render: (t) => money.figure(t.value),
    },
    { key: "basis", header: "Basis", footnote: true, render: (t) => t.basis },
  ];

  return (
    <Load of={depots} beside quietWhileLoading>
      {(read) => {
        const depotName = nameOfDepot(read, depot);
        return (
          <div className="analytics-page">
            <PageHeader
              title="Value at risk"
              description={
                <Load of={list} beside quietWhileLoading>
                  {(body) => body && atRiskLede(body.tyres.length, body.judgedAt, depot, depotName)}
                </Load>
              }
            />
            <Load of={depots} beside>
              {() => null}
            </Load>
            <FilterBar refresh={<Refresh of={list} />} />
            <Load of={list}>
              {(body) => {
                const running = atRiskClassView(body.running);
                const spare = atRiskClassView(body.spare);
                return (
                  <>
                    <div className="tile-grid">
                      <Metric
                        label="Running"
                        value={money.figure(running.value)}
                        detail={running.detail}
                        headingLevel={2}
                        data-requirement="FR-RPT-040"
                      />
                      <Metric
                        label="Spares"
                        value={money.figure(spare.value)}
                        detail={spare.detail}
                        headingLevel={2}
                      />
                    </div>
                    <Card padding="none">
                      <DataTable
                        caption="Tyres at or below the removal threshold"
                        columns={columns}
                        rows={atRiskRows(body.tyres, formatInstant)}
                        rowKey={(t) => t.key}
                        cardHeadingLevel={2}
                        empty={
                          <NothingToShow
                            hiding={hidingDepot(depot, depotName)}
                            onClear={() => setSearch(new URLSearchParams())}
                            title={absenceLabel("noTyresAtRisk")}
                            headingLevel={2}
                          >
                            {absenceLabel("noTyresAtRiskBody")}
                          </NothingToShow>
                        }
                      />
                    </Card>
                  </>
                );
              }}
            </Load>
            <p className="clock-note">Times are {actor?.timezone ?? "UTC"}.</p>
          </div>
        );
      }}
    </Load>
  );
}
