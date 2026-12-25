import { taskPath } from "../capture/taskGate";
import { useTenantDate } from "../time/tenantTime";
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
  const tenantDate = useTenantDate();
  return (
    <ListRow to={taskPath(task)}>
      {task.fleetNumber}, due {tenantDate(task.dueAt)}
      {task.overdue ? " (overdue)" : ""}
    </ListRow>
  );
}
