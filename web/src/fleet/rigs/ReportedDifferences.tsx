import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";

import {
  applyReportedDifference,
  dismissReportedDifference,
  fetchReportedDifferences,
  type ReportedDifference,
} from "../../api/observations";
import { getDevTenantId } from "../../api/devTenant";
import {
  dismissTyreDifference,
  fetchTyreDifferences,
  type TyreDifference,
} from "../../api/tyreDifferences";
import { refusalMessage } from "../../api/refusal";
import { useCan } from "../../auth/actorContext";
import { useTenantDate } from "../../time/tenantTime";
import { Banner } from "../../ui/Banner";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { Field } from "../../ui/Field";
import { TextInput } from "../../ui/TextInput";
import { useFormMutation } from "../useFormMutation";
import { observationsKey, rigsKey, tyreDifferencesKey, vehiclesKey } from "../unit/queryKeys";
import "../fleet.css";

// The codes these writes can actually raise: TY022 is the resolution's own
// refusals, TY017 arrives when a seen unit has since been disposed/coupled
// elsewhere, TY012 is an out-of-view report (falls to the fallback for a
// depot manager).
const WORDING = {
  speakable: ["TY022", "TY017", "TY012"],
  forbidden: "You do not have permission to action a reported difference.",
  fallback: "The report could not be actioned. Refresh and retry.",
};

// The driver's sentence in yard words. The date is the CAPTURE's, not the
// submit's: ADR-0009's outbox can deliver hours later, and the controller
// is being asked about when the coupling was seen.
function sentence(row: ReportedDifference, asDate: (instant: string) => string): string {
  const missing = row.removed.join(", ");
  const verb = row.removed.length === 1 ? "was" : "were";
  return `${row.driver.displayName} reported on ${asDate(row.startedAt)} that ${missing} ${verb} not coupled to ${row.rig.motiveFleetNumber}'s rig.`;
}

function DifferenceCard({
  row,
  tenantKey,
  onActed,
}: {
  row: ReportedDifference;
  tenantKey: string;
  onActed: (sentence: string) => void;
}) {
  const asDate = useTenantDate();
  const canAction = useCan("ManageAssignments");
  const [note, setNote] = useState("");
  const stale = row.stale;

  const invalidate = [observationsKey(tenantKey), rigsKey(tenantKey), vehiclesKey(tenantKey)];
  const apply = useFormMutation({
    mutate: () => applyReportedDifference(row.id, note.trim() === "" ? {} : { note: note.trim() }),
    invalidate,
    onSuccess: () => onActed(`The report on ${row.rig.motiveFleetNumber}'s rig was applied.`),
  });
  const dismiss = useFormMutation({
    mutate: () => dismissReportedDifference(row.id, { note: note.trim() }),
    invalidate,
    onSuccess: () => onActed(`The report on ${row.rig.motiveFleetNumber}'s rig was dismissed.`),
  });
  const error = apply.error ?? dismiss.error;

  return (
    <li className="fleet-report">
      <p className="fleet-report__sentence">{sentence(row, asDate)}</p>
      {canAction && (
        <div className="fleet-toolbar">
          <Field label="Note" className="fleet-field-narrow">
            <TextInput
              id={`note-${row.id}`}
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          {stale ? (
            <p className="fleet-hint">This rig has since ended; dismiss the report.</p>
          ) : (
            <Button
              variant="primary"
              disabled={apply.isPending}
              onClick={() => apply.submit(undefined)}
            >
              Apply
            </Button>
          )}
          <Button
            disabled={dismiss.isPending || note.trim() === ""}
            onClick={() => dismiss.submit(undefined)}
          >
            Dismiss
          </Button>
        </div>
      )}
      {error !== null && error !== undefined && (
        <Banner tone="critical" title={refusalMessage(error, WORDING)} />
      )}
    </li>
  );
}

// TY022 is the dismissal's own refusals and TY012 a report out of view
// (000076).
const TYRE_WORDING = {
  speakable: ["TY022", "TY012"],
  forbidden: "You do not have permission to dismiss a tyre report.",
  fallback: "The report could not be dismissed. Refresh and retry.",
};

// TYRE-448 (U287 item 2): the driver said the tyre at a position is not the
// one on record. There is nothing to apply: the controller records the tyre
// change on the unit's page, which clears the report, or dismisses it.
function TyreReportRow({
  row,
  tenantKey,
  onActed,
}: {
  row: TyreDifference;
  tenantKey: string;
  onActed: (sentence: string) => void;
}) {
  const asDate = useTenantDate();
  const canDismiss = useCan("ManageAssets");
  const [note, setNote] = useState("");
  const where = `${row.unit.fleetNumber} position ${row.position.code}`;
  const dismiss = useFormMutation({
    mutate: () => dismissTyreDifference(row.id, { note: note.trim() }),
    invalidate: [tyreDifferencesKey(tenantKey)],
    onSuccess: () => onActed(`The report on ${where} was dismissed.`),
  });
  const unitPath = `/fleet/units/${row.unit.id}`;

  return (
    <li className="fleet-report">
      {/* The capture's date, as the rig report's sentence gives it. */}
      <p className="fleet-report__sentence">
        {`${row.driver.displayName} reported on ${asDate(row.startedAt)} that the tyre at ${where} is not ${row.tyre.code}.`}
      </p>
      {row.reports > 1 && <p className="fleet-hint">{`Reported ${String(row.reports)} times`}</p>}
      <p className="fleet-hint">
        Record the tyre change on the unit's page, or dismiss this report.
      </p>
      <div className="fleet-toolbar">
        <Link to={unitPath}>Open unit</Link>
        <Link to={`${unitPath}/inspections/${row.inspectionId}`}>Open inspection</Link>
      </div>
      {canDismiss && (
        <div className="fleet-toolbar">
          <Field
            label="Reason"
            hint="For example: tapped by mistake, or checked and the record is right."
            className="fleet-field-narrow"
          >
            <TextInput
              id={`reason-${row.id}`}
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </Field>
          <Button
            disabled={dismiss.isPending || note.trim() === ""}
            onClick={() => dismiss.submit(undefined)}
          >
            Dismiss
          </Button>
        </div>
      )}
      {dismiss.error !== null && dismiss.error !== undefined && (
        <Banner tone="critical" title={refusalMessage(dismiss.error, TYRE_WORDING)} />
      )}
    </li>
  );
}

// D5: the reports sit above the register they change, because acting on one
// is what the controller came to this screen to do. Nothing renders when
// there are none. An empty state here would be a permanent line of furniture
// on a screen whose own job is the rig list below it.
export function ReportedDifferences() {
  const tenantKey = getDevTenantId() ?? "default";
  const reports = useQuery({
    queryKey: observationsKey(tenantKey),
    queryFn: () => fetchReportedDifferences(),
  });
  // A failed read, as from an API older than the web, is no tyre reports:
  // the rig reports still show (spec, Lead's call 24).
  const tyres = useQuery({
    queryKey: tyreDifferencesKey(tenantKey),
    queryFn: () => fetchTyreDifferences(),
    retry: false,
  });
  const rigRows = reports.data ?? [];
  const tyreRows = tyres.data ?? [];
  // NFR-USE-010: held here, not on the card, so it outlives the card the
  // refetch removes, as RetreadQueue holds closedCode.
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const status = confirmed === null ? null : <p role="status">{confirmed}</p>;

  if (rigRows.length === 0 && tyreRows.length === 0) {
    return status;
  }
  return (
    <>
      {status}
      <Card title="Reported differences" padding="none">
        <ul className="fleet-reports">
          {rigRows.map((row) => (
            <DifferenceCard key={row.id} row={row} tenantKey={tenantKey} onActed={setConfirmed} />
          ))}
          {tyreRows.map((row) => (
            <TyreReportRow key={row.id} row={row} tenantKey={tenantKey} onActed={setConfirmed} />
          ))}
        </ul>
      </Card>
    </>
  );
}
