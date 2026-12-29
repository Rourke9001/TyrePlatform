import { useState } from "react";
import { Link } from "react-router";

import {
  applyReportedDifference,
  dismissReportedDifference,
  type ReportedDifference,
} from "../../api/observations";
import { getDevTenantId } from "../../api/devTenant";
import { dismissTyreDifference, type TyreDifference } from "../../api/tyreDifferences";
import { refusalMessage, type RefusalWording } from "../../api/refusal";
import { useCan } from "../../auth/actorContext";
import { Load } from "../../office/Load";
import { theReportsOnRigs, theReportsOnTyres } from "../../office/reads";
import { useTenantDate } from "../../time/tenantTime";
import { Banner } from "../../ui/Banner";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { Field } from "../../ui/Field";
import { TextInput } from "../../ui/TextInput";
import { useFormMutation } from "../useFormMutation";
import { observationsKey, rigsKey, tyreDifferencesKey, vehiclesKey } from "../unit/queryKeys";
import "../fleet.css";

const WORDING: RefusalWording = {
  speakable: ["TY022", "TY017", "TY012"],
  forbidden: "You do not have permission to action a reported difference.",
  fallback: "The report could not be actioned. Refresh and retry.",
};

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

const TYRE_WORDING: RefusalWording = {
  speakable: ["TY022", "TY012"],
  forbidden: "You do not have permission to dismiss a tyre report.",
  fallback: "The report could not be dismissed. Refresh and retry.",
};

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

function Reports({ silent, onActed }: { silent: boolean; onActed: (sentence: string) => void }) {
  const tenantKey = getDevTenantId() ?? "default";
  return (
    <Card
      title={silent ? null : "Reported differences"}
      padding="none"
      className={silent ? "fleet-reported--silent" : "fleet-reported"}
    >
      <Load of={theReportsOnRigs()} beside quietWhileLoading>
        {(rows) =>
          rows !== null &&
          rows.length > 0 && (
            <ul className="fleet-reports">
              {rows.map((row) => (
                <DifferenceCard key={row.id} row={row} tenantKey={tenantKey} onActed={onActed} />
              ))}
            </ul>
          )
        }
      </Load>
      <Load of={theReportsOnTyres()} beside quietWhileLoading>
        {(rows) =>
          rows !== null &&
          rows.length > 0 && (
            <ul className="fleet-reports">
              {rows.map((row) => (
                <TyreReportRow key={row.id} row={row} tenantKey={tenantKey} onActed={onActed} />
              ))}
            </ul>
          )
        }
      </Load>
    </Card>
  );
}

export function ReportedDifferences() {
  const [confirmed, setConfirmed] = useState<string | null>(null);
  return (
    <>
      {confirmed !== null && <p role="status">{confirmed}</p>}
      <Load of={theReportsOnRigs()} beside quietWhileLoading>
        {(onRigs, rigs) => (
          <Load of={theReportsOnTyres()} beside quietWhileLoading>
            {(onTyres, tyres) => (
              <Reports
                silent={!rigs.failed && !tyres.failed && !onRigs?.length && !onTyres?.length}
                onActed={setConfirmed}
              />
            )}
          </Load>
        )}
      </Load>
    </>
  );
}
