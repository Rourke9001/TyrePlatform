import { Link, useSearchParams } from "react-router";

import type { ExceptionsParams } from "../api/dashboard";
import { useActor } from "../auth/actorContext";
import { absenceLabel } from "../domain/vocabulary";
import { Load } from "../office/Load";
import { theDepotsFor, theExceptions } from "../office/reads";
import { useTenantInstant } from "../time/tenantTime";
import { Card } from "../ui/Card";
import { Checkbox } from "../ui/Checkbox";
import { DataTable, type Column } from "../ui/DataTable";
import { Field } from "../ui/Field";
import { PageHeader } from "../ui/PageHeader";
import { nameOfDepot } from "./dashboardParams";
import { ExceptionSeverity } from "./ExceptionSeverity";
import {
  ASSIGNED_TO_ME,
  exceptionRows,
  exceptionsLede,
  nothingHidden,
  readExceptionsParams,
  ruleOptions,
  severityOptions,
  statusOptions,
  whatHidesExceptions,
  writeExceptionsParams,
  type ExceptionRowView,
} from "./exceptions.view";
import { FilterBar } from "./FilterBar";
import { FilterSelect } from "./FilterSelect";
import { NothingToShow } from "./NothingToShow";
import { Refresh } from "./Refresh";
import "./analytics.css";

const columns: Column<ExceptionRowView>[] = [
  {
    key: "rule",
    header: "Rule",
    render: (r) => (
      <Link className="cell-rule" to={`/exceptions/${r.id}`}>
        {r.ruleName} <span className="rule-code">{r.ruleCode}</span>
      </Link>
    ),
  },
  { key: "severity", header: "Severity", render: (r) => <ExceptionSeverity code={r.severity} /> },
  {
    key: "unit",
    header: "Unit",
    nowrap: true,
    render: (r) => <Link to={`/fleet/units/${r.vehicleId}`}>{r.fleetNumber}</Link>,
  },
  { key: "position", header: "Position", render: (r) => r.position },
  {
    key: "measure",
    header: "Measure against threshold",
    align: "right",
    mono: true,
    render: (r) => r.measure,
  },
  { key: "seen", header: "Last seen", render: (r) => r.seen },
  { key: "status", header: "Status", render: (r) => r.status },
  { key: "assignee", header: "Assigned to", render: (r) => r.assignee },
];

const EMPTY = {
  open: ["noOpenExceptions", "noOpenExceptionsBody"],
  closed: ["noClosedExceptions", "noClosedExceptionsBody"],
  all: ["noExceptions", "noExceptionsBody"],
} as const;

export default function Exceptions() {
  const [search, setSearch] = useSearchParams();
  const params = readExceptionsParams(search);
  const actor = useActor();
  const formatInstant = useTenantInstant();
  const list = theExceptions(params);
  const depots = theDepotsFor(params.depot);
  const [emptyTitle, emptyBody] = EMPTY[params.state ?? "open"];

  const show = (next: ExceptionsParams) => setSearch(writeExceptionsParams(next));
  const update = (next: Partial<ExceptionsParams>) => show({ ...params, ...next });

  return (
    <Load of={depots} beside quietWhileLoading>
      {(read) => {
        const depotName = nameOfDepot(read, params.depot);
        return (
          <div className="analytics-page">
            <PageHeader
              title="Exceptions"
              description={
                <Load of={list} beside quietWhileLoading>
                  {(body) =>
                    body && exceptionsLede(body.exceptions, body.judgedAt, params, depotName)
                  }
                </Load>
              }
            />
            <Load of={depots} beside>
              {() => null}
            </Load>
            <FilterBar refresh={<Refresh of={list} />}>
              <Field label="Severity">
                <FilterSelect
                  id="severity"
                  value={params.severity ?? ""}
                  onValueChange={(v) => update({ severity: v === "" ? undefined : v })}
                  options={severityOptions()}
                />
              </Field>
              <Load of={list} beside quietWhileLoading>
                {(body) => (
                  <Field label="Rule">
                    <FilterSelect
                      id="rule"
                      value={params.rule ?? ""}
                      onValueChange={(v) => update({ rule: v === "" ? undefined : v })}
                      options={ruleOptions(body?.exceptions ?? [], params.rule)}
                    />
                  </Field>
                )}
              </Load>
              <Field label="Status">
                <FilterSelect
                  id="status"
                  value={params.state ?? ""}
                  onValueChange={(v) =>
                    update({ state: v === "closed" || v === "all" ? v : undefined })
                  }
                  options={statusOptions()}
                />
              </Field>
              <Checkbox
                id="mine"
                label={ASSIGNED_TO_ME}
                checked={params.assignee === "me"}
                onChange={(e) => update({ assignee: e.target.checked ? "me" : undefined })}
              />
            </FilterBar>
            <Load of={list}>
              {({ exceptions }) => (
                <Card padding="none">
                  <DataTable
                    className="exceptions-list"
                    caption="Exceptions"
                    columns={columns}
                    rows={exceptionRows(exceptions, formatInstant)}
                    rowKey={(r) => r.key}
                    rowTone={(r) => r.tone}
                    cardHeadingLevel={2}
                    empty={
                      <NothingToShow
                        hiding={whatHidesExceptions(params, depotName)}
                        onClear={() => show(nothingHidden(params))}
                        title={absenceLabel(emptyTitle)}
                        headingLevel={2}
                      >
                        {absenceLabel(emptyBody)}
                      </NothingToShow>
                    }
                  />
                </Card>
              )}
            </Load>
            <p className="clock-note">
              Times are {actor?.timezone ?? "UTC"}. Each row is judged at the inspection it was last
              seen on, so a row can be older than today's value at risk.
            </p>
          </div>
        );
      }}
    </Load>
  );
}
