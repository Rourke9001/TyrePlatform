import { Link } from "react-router";

import type { UnitInspection } from "../../api/inspections";
import { inspectionMarkLabel } from "../../domain/vocabulary";
import { formatCount } from "../../format/numbers";
import { CouldNotLoad, Shown } from "../../office/Load";
import { useTenantInstant } from "../../time/tenantTime";
import { Badge } from "../../ui/Badge";
import { Card } from "../../ui/Card";
import { DataTable, type Column } from "../../ui/DataTable";
import { EmptyState } from "../../ui/EmptyState";
import { ListIcon } from "../../ui/icons/List";
import { LeavingButton } from "../../ui/LeavingButton";
import { useUnitLabels } from "../../units/units";
import { inspectionMark, odometerCell, voidedText } from "./inspection.view";
import { useUnitInspections } from "./inspections.data";

export function UnitInspectionList({ unitId }: { unitId: string }) {
  const asInstant = useTenantInstant();
  const units = useUnitLabels();
  const { of, read, older } = useUnitInspections(unitId);
  const pathOf = (row: UnitInspection) => `/fleet/units/${unitId}/inspections/${row.inspectionId}`;

  const columns: Column<UnitInspection>[] = [
    {
      key: "when",
      header: "When",
      nowrap: true,
      render: (row) => <Link to={pathOf(row)}>{asInstant(row.submittedAt)}</Link>,
    },
    { key: "driver", header: "Driver", render: (row) => row.driver.displayName },
    {
      key: "odometer",
      header: "Odometer",
      render: (row) => odometerCell(row, units.distance),
    },
    {
      key: "positions",
      header: "Positions read",
      align: "right",
      render: (row) => formatCount(row.positionsRead),
    },
    {
      key: "warnings",
      header: "Warnings",
      align: "right",
      render: (row) => formatCount(row.warningCount),
    },
    {
      key: "status",
      header: "Status",
      render: (row) => {
        const mark = inspectionMark(row);
        if (mark === null) return "—";
        return (
          <span className="unit-inspection-status">
            <Badge>{inspectionMarkLabel(mark)}</Badge>
            {mark === "voided" && (
              <span className="unit-note">
                {voidedText(row, row.voidedAt === null ? null : asInstant(row.voidedAt))}
              </span>
            )}
          </span>
        );
      },
    },
  ];

  return (
    <Card title="Inspections" padding="md">
      <Shown of={of} read={read} beside>
        {(past) =>
          past !== null && (
            <>
              <DataTable
                caption="Inspections, newest first"
                columns={columns}
                rows={past.pages.flatMap((page) => page.inspections)}
                rowKey={(row) => row.inspectionId}
                rowHeaderKey="when"
                empty={
                  <EmptyState
                    kind="nothing yet"
                    icon={ListIcon}
                    className="unit-empty"
                    title="No inspections yet."
                  />
                }
              />
              {older.are && (
                <div className="unit-inspection-more">
                  {older.failure !== null && (
                    <CouldNotLoad
                      what="the older inspections"
                      failure={older.failure}
                      press={older.press}
                    />
                  )}
                  <LeavingButton loading={older.asking} onClick={older.ask}>
                    Show older inspections
                  </LeavingButton>
                </div>
              )}
            </>
          )
        }
      </Shown>
    </Card>
  );
}
