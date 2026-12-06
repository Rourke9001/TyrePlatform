// The Radix pickers' look; the rest of the page is Tread's.
import "../ui/legacy/ui.css";
import { Link, useSearchParams } from "react-router";

import type { ExceptionsParams } from "../api/dashboard";
import { useActor } from "../auth/actorContext";
import { absenceLabel } from "../domain/vocabulary";
import { useTenantInstant } from "../time/tenantTime";
import { Banner } from "../ui/Banner";
import { Card } from "../ui/Card";
import { Checkbox } from "../ui/Checkbox";
import { DataTable, type Column } from "../ui/DataTable";
import { EmptyState } from "../ui/EmptyState";
import { Field } from "../ui/Field";
import { Select } from "../ui/legacy/Select";
import { PageHeader } from "../ui/PageHeader";
import { useDepotName, useExceptions } from "./dashboard.data";
import { ExceptionSeverity } from "./ExceptionSeverity";
import {
  exceptionRows,
  exceptionsLede,
  readExceptionsParams,
  ruleOptions,
  severityOptions,
  statusOptions,
  writeExceptionsParams,
  type ExceptionRowView,
} from "./exceptions.view";
import { FilterBar } from "./FilterBar";
import "./analytics.css";

const columns: Column<ExceptionRowView>[] = [
  {
    key: "rule",
    header: "Rule",
    // The code sits on its own line: it is what ties a row back to the
    // specification.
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

// The empty list's words for each status (U48).
const EMPTY = {
  open: ["noOpenExceptions", "noOpenExceptionsBody"],
  closed: ["noClosedExceptions", "noClosedExceptionsBody"],
  all: ["noExceptions", "noExceptionsBody"],
} as const;

// U18: the filtered table the dashboard's tiles link to. Its filters are
// the Severity, Rule and Status pickers and "Assigned to me": no tabs,
// search or side sheet (TYRE-443 spec, what does not port; TYRE-243 D9).
export default function Exceptions() {
  const [search, setSearch] = useSearchParams();
  const params = readExceptionsParams(search);
  const actor = useActor();
  const formatInstant = useTenantInstant();
  const list = useExceptions(params);
  const depotName = useDepotName(params.depot);
  const rows = list.data?.exceptions ?? [];

  const [emptyTitle, emptyBody] = EMPTY[params.state ?? "open"];

  function update(next: Partial<ExceptionsParams>) {
    setSearch(writeExceptionsParams({ ...params, ...next }));
  }

  return (
    <div className="analytics-page">
      <PageHeader
        title="Exceptions"
        description={
          list.data
            ? exceptionsLede(rows.length, list.data.judgedAt, params.depot, depotName, params.state)
            : undefined
        }
      />
      <FilterBar onRefresh={() => void list.refetch()} refreshing={list.isFetching}>
        <Field label="Severity">
          <Select
            id="severity"
            value={params.severity ?? ""}
            onValueChange={(v) => update({ severity: v === "" ? undefined : v })}
            options={severityOptions()}
          />
        </Field>
        <Field label="Rule">
          <Select
            id="rule"
            value={params.rule ?? ""}
            onValueChange={(v) => update({ rule: v === "" ? undefined : v })}
            options={ruleOptions(rows, params.rule)}
          />
        </Field>
        <Field label="Status">
          <Select
            id="status"
            value={params.state ?? ""}
            onValueChange={(v) => update({ state: v === "closed" || v === "all" ? v : undefined })}
            options={statusOptions()}
          />
        </Field>
        <Checkbox
          id="mine"
          label="Assigned to me"
          checked={params.assignee === "me"}
          onChange={(e) => update({ assignee: e.target.checked ? "me" : undefined })}
        />
      </FilterBar>
      {list.isError ? (
        <Banner tone="warning" title="The exceptions list did not load." />
      ) : (
        <Card padding="none">
          <DataTable
            caption="Exceptions"
            columns={columns}
            rows={exceptionRows(rows, formatInstant)}
            rowKey={(r) => r.key}
            rowTone={(r) => r.tone}
            loading={list.isPending}
            cardHeadingLevel={2}
            empty={
              <EmptyState title={absenceLabel(emptyTitle)} headingLevel={2}>
                {absenceLabel(emptyBody)}
              </EmptyState>
            }
          />
        </Card>
      )}
      {/* Rule 6: every time above is the tenant's, and the zone is named
          once, here, rather than on each row. */}
      <p className="clock-note">
        Times are {actor?.timezone ?? "UTC"}. Each row is judged at the inspection it was last seen
        on, so a row can be older than today's value at risk.
      </p>
    </div>
  );
}
