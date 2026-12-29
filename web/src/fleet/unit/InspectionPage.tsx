import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";

import { ApiError } from "../../api/apiError";
import type { InspectionDetail, InspectionWarning } from "../../api/inspections";
import {
  inspectionWarningLabel,
  photoNotReceivedLabel,
  warningResponseLabel,
} from "../../domain/vocabulary";
import { formatMm, plural } from "../../format/numbers";
import { useRecordTitle } from "../../shell/pageTitle";
import { useTenantInstant } from "../../time/tenantTime";
import { Banner } from "../../ui/Banner";
import { Button } from "../../ui/Button";
import { Card } from "../../ui/Card";
import { DataTable, type Column } from "../../ui/DataTable";
import { EmptyState } from "../../ui/EmptyState";
import { ListIcon } from "../../ui/icons/List";
import { TyreIcon } from "../../ui/icons/Tyre";
import { KeyValue } from "../../ui/KeyValue";
import { PageHeader } from "../../ui/PageHeader";
import { TreadText } from "../../ui/TreadText";
import { useUnitLabels } from "../../units/units";
import {
  inspectionMark,
  inspectionRows,
  odometerCell,
  pressureText,
  treadText,
  voidedText,
  warningValueText,
  type InspectionRow,
} from "./inspection.view";
import { useCan } from "../../auth/actorContext";
import { PhotoShelf } from "../PhotoShelf";
import { useUnitInspection } from "./inspections.data";
import { VoidInspectionDialog } from "./VoidInspectionDialog";
import "./unit.css";

export function InspectionPage({ unitId, inspectionId }: { unitId: string; inspectionId: string }) {
  const read = useUnitInspection(unitId, inspectionId);
  const [status, setStatus] = useState("");
  const gone = read.error instanceof ApiError && read.error.status === 404;
  useRecordTitle(
    !gone && read.data !== undefined ? `Inspection of ${read.data.inspection.fleetNumber}` : null,
  );

  if (read.isPending) return <p className="unit-note">Loading…</p>;

  if (gone) {
    return (
      <EmptyState
        kind="nothing yet"
        icon={ListIcon}
        headingLevel={2}
        title="This inspection is not on this unit."
        action={<Link to={`/fleet/units/${unitId}`}>Back to the unit</Link>}
      />
    );
  }

  if (read.data === undefined) {
    return (
      <Banner
        tone="critical"
        title={<h2 className="unit-banner-heading">Inspection didn&apos;t load</h2>}
        action={
          <Button variant="primary" onClick={() => void read.refetch()}>
            Retry
          </Button>
        }
      >
        <p className="unit-banner-body">
          The server could not be reached. Check your connection, then retry.
        </p>
      </Banner>
    );
  }

  return (
    <InspectionBody
      unitId={unitId}
      detail={read.data}
      status={status}
      refreshFailed={read.isError}
      onRetry={() => void read.refetch()}
      onVoided={() => {
        setStatus(
          "Inspection voided. Its readings no longer count toward condition or exceptions.",
        );
      }}
    />
  );
}

type KeyedWarning = InspectionWarning & { key: string };

function InspectionBody({
  unitId,
  detail,
  status,
  refreshFailed,
  onRetry,
  onVoided,
}: {
  unitId: string;
  detail: InspectionDetail;
  status: string;
  refreshFailed: boolean;
  onRetry: () => void;
  onVoided: () => void;
}) {
  const canVoid = useCan("VoidInspection");
  const [voiding, setVoiding] = useState(false);
  const asInstant = useTenantInstant();
  const units = useUnitLabels();
  const row = detail.inspection;
  const mark = inspectionMark(row);
  // Chromium fires blur when a focused button is removed; Firefox and WebKit do
  // not. So blur clears buttonFocused only if the button is still in the
  // document.
  const heading = useRef<HTMLHeadingElement>(null);
  const voidButton = useRef<HTMLButtonElement>(null);
  const offered = useRef(false);
  const buttonFocused = useRef(false);
  useEffect(() => {
    if (voiding || mark !== "voided" || !(offered.current || buttonFocused.current)) return;
    offered.current = false;
    buttonFocused.current = false;
    const active = document.activeElement;
    if (active === null || active === document.body) heading.current?.focus();
  }, [voiding, mark]);
  const inspectedAtText = asInstant(row.submittedAt);
  const others = detail.units.filter((u) => u.fleetNumber !== row.fleetNumber);
  const [openPhotoReadingIds, setOpenPhotoReadingIds] = useState<ReadonlySet<string>>(new Set());
  const photosId = useId();
  const toggle = (readingId: string) => {
    setOpenPhotoReadingIds((was) => {
      const next = new Set(was);
      if (!next.delete(readingId)) next.add(readingId);
      return next;
    });
  };
  const shelf = detail.readings.flatMap((r) =>
    openPhotoReadingIds.has(r.readingId)
      ? r.photos.map((p) => ({
          id: p.id,
          caption: `Position ${r.positionCode}`,
          meta: asInstant(p.capturedAt),
        }))
      : [],
  );

  const warnings = detail.warnings.map((w, i) => ({ ...w, key: String(i) }));
  const warningColumns: Column<KeyedWarning>[] = [
    {
      key: "warning",
      header: "Warning",
      render: (w) => inspectionWarningLabel(w.code),
    },
    {
      key: "position",
      header: "Position",
      nowrap: true,
      render: (w) => w.positionCode ?? "Whole unit",
    },
    { key: "value", header: "Value entered", render: (w) => warningValueText(w, units) ?? "—" },
    {
      key: "response",
      header: "Driver's response",
      render: (w) => warningResponseLabel(w.response),
    },
  ];

  const readingColumns: Column<InspectionRow>[] = [
    {
      key: "position",
      header: "Position",
      nowrap: true,
      render: (r) => (r.kind === "reading" ? r.reading.positionCode : r.spare.positionCode),
    },
    {
      key: "tyre",
      header: "Tyre",
      mono: true,
      render: (r) => (r.kind === "reading" ? (r.reading.displayCode ?? "Not on record") : "—"),
    },
    {
      key: "readings",
      header: "Readings",
      render: (r) => {
        if (r.kind === "absent") return "Reported absent";
        if (r.reading.treadsMm.length === 0) return "No tread entered";
        return <TreadText {...treadText(r.reading)} underTreadTitle />;
      },
    },
    {
      key: "lowest",
      header: "Lowest",
      align: "right",
      nowrap: true,
      render: (r) =>
        r.kind === "reading" && r.reading.governingTreadMm !== null
          ? formatMm(r.reading.governingTreadMm)
          : "—",
    },
    {
      key: "pressure",
      header: "Pressure",
      render: (r) => (r.kind === "reading" ? pressureText(r.reading, units.pressure) : "—"),
    },
    {
      key: "damage",
      header: "Damage",
      render: (r) =>
        r.kind === "reading" && r.reading.damageFlag
          ? (r.reading.damageType ?? "Damage noted")
          : "None",
    },
    {
      key: "note",
      header: "Note",
      render: (r) => (r.kind === "reading" ? (r.reading.note ?? "—") : "—"),
    },
    {
      key: "photos",
      header: "Photos",
      nowrap: true,
      render: (r) => {
        const count = r.kind === "reading" ? r.reading.photos.length : 0;
        if (r.kind === "reading" && count === 0 && r.reading.photoAsked) {
          return photoNotReceivedLabel(null);
        }
        if (r.kind !== "reading" || count === 0) return "None";
        const open = openPhotoReadingIds.has(r.reading.readingId);
        const readingId = r.reading.readingId;
        return (
          <Button
            variant="ghost"
            aria-expanded={open}
            aria-controls={open ? photosId : undefined}
            onClick={() => {
              toggle(readingId);
            }}
          >
            {open ? "Hide photos" : `Show ${plural(count, "photo", "photos")}`}
          </Button>
        );
      },
    },
  ];

  const standing =
    mark === "latest" ? "Latest inspection" : mark === "voided" ? "Voided" : "Not the latest";

  return (
    <section className="unit-detail tr-stack" aria-labelledby="inspection-heading">
      <PageHeader
        back={{ label: `Back to ${row.fleetNumber}`, to: `/fleet/units/${unitId}` }}
        headingRef={heading}
        title={`Inspection of ${row.fleetNumber}`}
        headingId="inspection-heading"
        description={`${plural(row.positionsRead, "position", "positions")} read on this unit`}
        actions={
          canVoid && mark !== "voided" ? (
            <Button
              ref={voidButton}
              variant="danger"
              onFocus={() => {
                buttonFocused.current = true;
              }}
              onBlur={(e) => {
                const button = e.currentTarget;
                queueMicrotask(() => {
                  if (button.isConnected) buttonFocused.current = false;
                });
              }}
              onClick={() => {
                offered.current = true;
                setVoiding(true);
              }}
            >
              Void inspection
            </Button>
          ) : undefined
        }
      />
      {/* Mounted while empty: screen readers announce a live region when its
          content changes, not when it arrives already filled. */}
      <p role="status" className={status === "" ? "tr-vh" : "unit-note"}>
        {status}
      </p>
      {refreshFailed && (
        <Banner
          tone="warning"
          title="This inspection couldn't be refreshed"
          action={
            <Button variant="secondary" onClick={onRetry}>
              Retry
            </Button>
          }
        >
          What&apos;s shown may be out of date. Check your connection, then retry.
        </Banner>
      )}
      {voiding && (
        <VoidInspectionDialog
          onClose={() => {
            if (mark !== "voided") offered.current = false;
            setVoiding(false);
          }}
          inspection={row}
          units={detail.units}
          inspectedAtText={inspectedAtText}
          onVoided={() => {
            setVoiding(false);
            onVoided();
          }}
          returnTo={voidButton}
        />
      )}

      {mark === "voided" && (
        <Banner tone="info" title="Voided">
          {voidedText(row, row.voidedAt === null ? null : asInstant(row.voidedAt))}
        </Banner>
      )}

      <Card padding="md">
        <KeyValue
          maxColumns={3}
          items={[
            { label: "When", value: inspectedAtText },
            { label: "Driver", value: row.driver.displayName },
            { label: "Odometer", value: odometerCell(row, units.distance) },
            { label: "Status", value: standing },
          ]}
        />
      </Card>

      {(row.comment !== null || row.defectReport !== null) && (
        <Card title="Driver's notes" padding="md">
          <KeyValue
            maxColumns={2}
            items={[
              ...(row.comment === null ? [] : [{ label: "Comment", value: row.comment }]),
              ...(row.defectReport === null
                ? []
                : [{ label: "Defect report", value: row.defectReport }]),
            ]}
          />
        </Card>
      )}

      {others.length > 0 && (
        <Card title="Read with" padding="md">
          <ul className="unit-inspection-units">
            {others.map((u) => (
              <li key={u.fleetNumber}>
                {u.vehicleId !== null && u.inScope ? (
                  <Link to={`/fleet/units/${u.vehicleId}/inspections/${row.inspectionId}`}>
                    {u.fleetNumber}
                  </Link>
                ) : (
                  u.fleetNumber
                )}
                {u.addressed ? " (the unit the inspection was started on)" : ""}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title="Warnings" padding="md">
        <DataTable
          caption="Warnings recorded"
          columns={warningColumns}
          rows={warnings}
          rowKey={(w) => w.key}
          rowHeaderKey="warning"
          empty={
            <EmptyState
              kind="nothing to do"
              className="unit-empty"
              title="No warnings were recorded."
            />
          }
        />
      </Card>

      <Card title="Readings" padding="md">
        <DataTable
          caption="Readings by position"
          columns={readingColumns}
          rows={inspectionRows(detail)}
          rowKey={(r) => (r.kind === "reading" ? r.reading.positionId : r.spare.positionId)}
          rowHeaderKey="position"
          empty={
            <EmptyState
              kind="nothing yet"
              icon={TyreIcon}
              className="unit-empty"
              title="No positions were read on this unit."
            />
          }
        />
      </Card>

      {shelf.length > 0 && (
        <Card title="Photographs" padding="md" id={photosId}>
          <PhotoShelf photos={shelf} />
        </Card>
      )}
    </section>
  );
}
