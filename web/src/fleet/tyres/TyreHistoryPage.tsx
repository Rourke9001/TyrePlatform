import { Fragment } from "react";

import { moneyText, useCurrency } from "../../api/money";
import type { TyreHistoryRecord } from "../../api/tyres";
import { inspectionMarkLabel } from "../../domain/vocabulary";
import { Load } from "../../office/Load";
import { thisTyre, tyresPlace } from "../../office/reads";
import { useRecordTitle } from "../../shell/pageTitle";
import { useTenantDate, useTenantInstant } from "../../time/tenantTime";
import { Badge } from "../../ui/Badge";
import { EmptyState } from "../../ui/EmptyState";
import { TyreIcon } from "../../ui/icons/Tyre";
import { PageHeader } from "../../ui/PageHeader";
import { Timeline } from "../../ui/Timeline";
import { TreadText } from "../../ui/TreadText";
import { useUnitLabels } from "../../units/units";
import {
  historyItems,
  tyreSummary,
  type HistoryFormat,
  type HistoryItem,
} from "./tyreHistory.view";
import "../fleet.css";

export function TyreHistoryPage({ tyreId }: { tyreId: string }) {
  return <Load of={thisTyre(tyreId)}>{(record) => <HistoryView record={record} />}</Load>;
}

function HistoryView({ record }: { record: TyreHistoryRecord }) {
  useRecordTitle(`Tyre ${record.tyre.displayCode}`);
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
        back={tyresPlace}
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
