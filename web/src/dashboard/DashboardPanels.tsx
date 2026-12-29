import { Link } from "react-router";

import type { DashboardBody } from "../api/dashboard";
import { absenceLabel, judgedAtLabel } from "../domain/vocabulary";
import { useTenantDate } from "../time/tenantTime";
import { Banner } from "../ui/Banner";
import { BandChart } from "../ui/BandChart";
import { Card } from "../ui/Card";
import { DataTable, type Column } from "../ui/DataTable";
import { EmptyState } from "../ui/EmptyState";
import { Metric } from "../ui/Metric";
import { useSpares } from "./dashboard.data";
import { panelsView, spareRows, type InflationRow, type SpareRowView } from "./dashboard.view";

interface DashboardPanelsProps {
  body: DashboardBody;
  depot?: string;
  canClearDepotFilter: boolean;
}

const inflationColumns: Column<InflationRow>[] = [
  { key: "band", header: "Band", render: (b) => b.band },
  { key: "readings", header: "Readings", align: "right", mono: true, render: (b) => b.readings },
  { key: "tyres", header: "Tyres", align: "right", mono: true, render: (b) => b.tyres },
  { key: "share", header: "Share of classified", align: "right", render: (b) => b.share },
  { key: "cold", header: "Cold", align: "right", mono: true, render: (b) => b.cold },
  { key: "hot", header: "Hot", align: "right", mono: true, render: (b) => b.hot },
  { key: "unknown", header: "Unknown basis", align: "right", mono: true, render: (b) => b.unknown },
];

const spareColumns: Column<SpareRowView>[] = [
  { key: "code", header: "Tyre", mono: true, nowrap: true, render: (s) => s.code },
  {
    key: "unit",
    header: "Unit",
    nowrap: true,
    render: (s) => <Link to={`/fleet/units/${s.vehicleId}`}>{s.fleetNumber}</Link>,
  },
  { key: "position", header: "Position", mono: true, render: (s) => s.position },
  { key: "tread", header: "Tread", align: "right", mono: true, render: (s) => s.tread },
  { key: "source", header: "Source", footnote: true, render: (s) => s.source },
  { key: "measured", header: "Last measured", render: (s) => s.measured },
  { key: "age", header: "Age (days)", align: "right", mono: true, render: (s) => s.age },
];

export function DashboardPanels({ body, depot, canClearDepotFilter }: DashboardPanelsProps) {
  const formatDate = useTenantDate();
  const { inflation, tread, forecast, wear } = panelsView(
    body,
    depot,
    canClearDepotFilter,
    formatDate,
  );
  const spares = useSpares(depot);

  return (
    <>
      <Card title="Inflation compliance" description={inflation.judged} className="overview-wide">
        {inflation.unavailable !== undefined ? (
          <p className="clock-note">{inflation.unavailable}</p>
        ) : (
          <>
            {inflation.window !== undefined && <p className="clock-note">{inflation.window}</p>}
            <DataTable
              caption="Inflation compliance by band"
              columns={inflationColumns}
              rows={inflation.rows}
              rowKey={(b) => b.key}
              empty={<EmptyState kind="nothing to do" title={absenceLabel("noReadingsInPeriod")} />}
            />
          </>
        )}
      </Card>

      <Card title="Tread depth" description={tread.judged}>
        <BandChart title="Tread depth across running positions" bands={tread.bands} />
      </Card>
      <div className="tile-stack">
        <Metric
          label="Replacement window opens"
          value={forecast.value}
          detail={forecast.detail}
          data-requirement="FR-DSH-009"
        >
          <p className="tile-judged">{forecast.judged}</p>
        </Metric>
        <Metric
          label="Irregular wear"
          value={wear.value}
          detail={wear.detail}
          link={wear.link}
          data-requirement="FR-DSH-016"
        >
          <p className="tile-judged">{wear.judged}</p>
        </Metric>
      </div>

      <Card
        title="Spares"
        description={spares.data ? judgedAtLabel(spares.data.judgedAt) : undefined}
        className="overview-wide"
      >
        {spares.isError ? (
          <Banner tone="warning" title="The spares list did not load." />
        ) : (
          <DataTable
            caption="Spare tyres"
            columns={spareColumns}
            rows={spares.data ? spareRows(spares.data.spares, formatDate) : []}
            rowKey={(s) => s.key}
            loading={spares.isPending}
            empty={
              <EmptyState kind="nothing to do" title={absenceLabel("noSpares")}>
                {absenceLabel("noSparesBody")}
              </EmptyState>
            }
          />
        )}
      </Card>
    </>
  );
}
