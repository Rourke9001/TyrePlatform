import { useActor } from "../auth/actorContext";
import { taskPath } from "../capture/taskGate";
import { formatTenantDate } from "../time/tenantTime";
import { ListRow } from "../ui/ListRow";
import type { MyTask } from "./driver.data";
import "./driver.css";

export function TaskLinks({ tasks }: { tasks: readonly MyTask[] }) {
  return (
    <ul className="tr-list driver-home__list">
      {tasks.map((t) => (
        <li key={t.id}>
          <TaskLink task={t} />
        </li>
      ))}
    </ul>
  );
}

export function TaskLink({ task }: { task: MyTask }) {
  const timeZone = useActor()?.timezone;
  const overdue = task.overdue ? " (overdue)" : "";
  const day = formatTenantDate(task.dueAt, timeZone ?? "UTC");
  const withDay = `${task.fleetNumber}, due ${day}${overdue}`;
  return (
    <ListRow to={taskPath(task)}>
      {timeZone !== undefined ? (
        withDay
      ) : (
        <span className="driver-home__before-the-day">
          <span style={{ visibility: "hidden" }}>{withDay}</span>
          <span>
            {task.fleetNumber}
            {overdue}
          </span>
        </span>
      )}
    </ListRow>
  );
}
