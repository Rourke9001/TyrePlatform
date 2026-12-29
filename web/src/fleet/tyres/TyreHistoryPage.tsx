import { Fragment } from "react";
import { Link } from "react-router";

import { ApiError } from "../../api/apiError";
import { moneyText, useCurrency } from "../../api/money";
import type { TyreHistoryRecord } from "../../api/tyres";
import { inspectionMarkLabel } from "../../domain/vocabulary";
import { useRecordTitle } from "../../shell/pageTitle";
import { useTenantDate, useTenantInstant } from "../../time/tenantTime";
import { Badge } from "../../ui/Badge";
import { Banner } from "../../ui/Banner";
import { Button } from "../../ui/Button";
import { EmptyState } from "../../ui/EmptyState";
import { TyreIcon } from "../../ui/icons/Tyre";
import { PageHeader } from "../../ui/PageHeader";
import { Skeleton } from "../../ui/Skeleton";
import { Timeline } from "../../ui/Timeline";
import { TreadText } from "../../ui/TreadText";
import { useUnitLabels } from "../../units/units";
import { useTyreHistory } from "./tyreHistory.data";
import {
  historyItems,
  tyreSummary,
  type HistoryFormat,
  type HistoryItem,
} from "./tyreHistory.view";
import "../fleet.css";

const BACK = { label: "Tyres", to: "/fleet/tyres" };

export function TyreHistoryPage({ tyreId }: { tyreId: string }) {
  const read = useTyreHistory(tyreId);
  const gone =
    read.error instanceof ApiError && (read.error.status === 404 || read.error.status === 400);
  useRecordTitle(!gone && read.data !== undefined ? `Tyre ${read.data.tyre.displayCode}` : null);

  if (read.isPending) {
    return (
      <section className="fleet-page tr-stack">
        <PageHeader title="Tyre" back={BACK} />
        <Skeleton lines={6} label="Loading the tyre's history…" />
      </section>
    );
  }

  if (gone) {
    return (
      <section className="fleet-page tr-stack">
        <PageHeader title="Tyre" back={BACK} />
        <EmptyState
          kind="nothing yet"
          icon={TyreIcon}
          headingLevel={2}
          title="No such tyre in this fleet."
          action={<Link to="/fleet/tyres">Back to tyres</Link>}
        />
      </section>
    );
  }

  if (read.data === undefined) {
    return (
      <section className="fleet-page tr-stack">
        <PageHeader title="Tyre" back={BACK} />
        <Banner
          tone="critical"
          title="The tyre's history did not load."
          action={
            <Button variant="primary" onClick={() => void read.refetch()}>
              Retry
            </Button>
          }
        />
      </section>
    );
  }

  return <HistoryView record={read.data} />;
}

function HistoryView({ record }: { record: TyreHistoryRecord }) {
  const currency = useCurrency();
  const f: HistoryFormat = {
    day: useTenantDate(),
    instant: useTenantInstant(),
    money: (value, visible) => moneyText(value, visible, currency),
    units: useUnitLabels(),
  };
  const items = historyItems(record, f);
  return (
    <section aria-labelledby="tyre-history-heading" className="fleet-page tr-stack">
      <PageHeader
        title={<span data-mono="true">{record.tyre.displayCode}</span>}
        headingId="tyre-history-heading"
        description={tyreSummary(record.tyre)}
        back={BACK}
      />
      {items.length === 0 ? (
        <EmptyState
          kind="nothing yet"
          icon={TyreIcon}
          headingLevel={2}
          title="Nothing is recorded for this tyre yet."
        />
      ) : (
        <Timeline
          aria-label="Tyre history"
          items={items.map((item) => ({
            id: item.id,
            when: item.when,
            title: item.title,
            tone: item.tone,
            detail: <Detail item={item} />,
          }))}
        />
      )}
    </section>
  );
}

function Detail({ item }: { item: HistoryItem }) {
  return (
    <>
      {item.facts.length > 0 ? (
        <div>
          {item.facts.map((fact, i) => (
            <Fragment key={i}>
              {i > 0 && " · "}
              {typeof fact === "string" ? fact : <TreadText {...fact} />}
            </Fragment>
          ))}
        </div>
      ) : null}
      {item.voided === null ? null : (
        <div>
          <Badge>{inspectionMarkLabel("voided")}</Badge> {item.voided}
        </div>
      )}
      {item.flagged === null ? null : <div>{item.flagged}</div>}
      {item.backdate === null ? null : <div>{item.backdate}</div>}
      {item.recordedBy === null ? null : <div>{item.recordedBy}</div>}
    </>
  );
}
