import type { UnitTask } from "../../api/tasks";
import type { Driver } from "../../api/trips";
import { useCan } from "../../auth/actorContext";
import { Load } from "../../office/Load";
import { openInspections, theDrivers } from "../../office/reads";
import { useTenantDate } from "../../time/tenantTime";
import { Card } from "../../ui/Card";
import { EmptyState } from "../../ui/EmptyState";
import { TableScroll } from "../../ui/DataTable";
import { NominateControl } from "./NominateControl";
import { taskDriverLabel, taskStatusLabel } from "./vocabulary";

const takesANominee = (task: UnitTask) => task.responsibleVia !== "TRIP";

export function UnitTaskList({ unitId }: { unitId: string }) {
  const canAssign = useCan("ManageAssignments");

  return (
    <Card title="Open inspections" padding="md">
      <Load of={openInspections(unitId)}>
        {(tasks) =>
          tasks.length === 0 ? (
            <EmptyState kind="nothing to do" className="unit-empty" title="No open inspections." />
          ) : canAssign && tasks.some(takesANominee) ? (
            <div className="tr-stack">
              <Load of={theDrivers()} beside quietWhileLoading>
                {(drivers, { loading }) => (
                  <TaskTable unitId={unitId} tasks={tasks} drivers={drivers} loading={loading} />
                )}
              </Load>
            </div>
          ) : (
            <TaskTable unitId={unitId} tasks={tasks} drivers={null} loading={null} />
          )
        }
      </Load>
    </Card>
  );
}

function TaskTable({
  unitId,
  tasks,
  drivers,
  loading,
}: {
  unitId: string;
  tasks: UnitTask[];
  drivers: Driver[] | null;
  loading: string | null;
}) {
  const asDate = useTenantDate();
  const canAssign = useCan("ManageAssignments");
  return (
    <TableScroll label="Open inspections table">
      <table className="unit-table">
        <thead>
          <tr>
            <th scope="col">Driver</th>
            <th scope="col">Due</th>
            <th scope="col">Status</th>
            {canAssign && <th scope="col">Nominate</th>}
          </tr>
        </thead>
        <tbody>
          {tasks.map((t) => (
            <tr key={t.id}>
              <th scope="row">{taskDriverLabel(t.responsibleDisplayName, t.responsibleVia)}</th>
              <td>{asDate(t.dueAt)}</td>
              <td>{taskStatusLabel(t.escalated, t.overdue)}</td>
              {canAssign && (
                <td>
                  {(drivers !== null || loading !== null) && takesANominee(t) && (
                    <NominateControl
                      taskId={t.id}
                      unitId={unitId}
                      drivers={drivers ?? []}
                      loading={loading}
                    />
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </TableScroll>
  );
}
