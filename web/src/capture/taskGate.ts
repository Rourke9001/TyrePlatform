import type { MyTask } from "../driver/driver.data";
import type { Draft } from "./draft";

export type TasksRead = readonly MyTask[] | "pending" | "failed";

export type GateDraft = Pick<Draft, "vehicleId" | "taskId" | "observedMemberVehicleIds">;

export type Gate =
  | { kind: "loading" }
  | { kind: "start"; task: MyTask }
  | { kind: "forward"; task: MyTask }
  | { kind: "pick"; tasks: readonly MyTask[] }
  | { kind: "nothing-due" }
  | { kind: "tasks-failed" }
  | { kind: "resume" }
  | { kind: "choose"; task: MyTask };

export function taskPath(t: MyTask): string {
  return `/capture/${t.captureVehicleId}?taskId=${t.id}`;
}

const byDueAt = (a: MyTask, b: MyTask) => Date.parse(a.dueAt) - Date.parse(b.dueAt);

export function openForUnit(
  tasks: readonly MyTask[],
  taskId: string | null,
  unit: string,
): MyTask | undefined {
  if (taskId === null) return undefined;
  return tasks.find((t) => t.id === taskId && t.captureVehicleId === unit);
}

export function gateFor(input: {
  unit: string;
  linkTaskId: string | null;
  draft: GateDraft | null;
  tasks: TasksRead;
}): Gate {
  const { unit, linkTaskId, draft, tasks } = input;
  if (draft !== null) {
    if (linkTaskId === null || linkTaskId === draft.taskId) return { kind: "resume" };
    if (tasks === "pending") return { kind: "loading" };
    if (tasks === "failed") return { kind: "resume" };
    const task = openForUnit(tasks, linkTaskId, unit);
    if (
      task !== undefined &&
      (task.vehicleId === draft.vehicleId ||
        draft.observedMemberVehicleIds.includes(task.vehicleId))
    ) {
      return { kind: "choose", task };
    }
    return { kind: "resume" };
  }
  if (tasks === "pending") return { kind: "loading" };
  if (tasks === "failed") return { kind: "tasks-failed" };
  const linked = openForUnit(tasks, linkTaskId, unit);
  if (linked !== undefined) return { kind: "start", task: linked };
  const mine = tasks.filter((t) => t.captureVehicleId === unit || t.vehicleId === unit);
  if (mine.length === 0) {
    const moved = tasks.find((t) => t.id === linkTaskId);
    return moved === undefined ? { kind: "nothing-due" } : { kind: "forward", task: moved };
  }
  if (mine.length > 1) {
    return { kind: "pick", tasks: [...mine].sort(byDueAt) };
  }
  const only = mine[0];
  return only.captureVehicleId === unit
    ? { kind: "start", task: only }
    : { kind: "forward", task: only };
}

export function citedTask(input: {
  preferredTask: MyTask | undefined;
  tasks: readonly MyTask[];
  unit: string;
  ticked: readonly string[];
}): MyTask | undefined {
  const { preferredTask, tasks, unit, ticked } = input;
  if (preferredTask !== undefined && ticked.includes(preferredTask.vehicleId)) return preferredTask;
  return tasks
    .filter((t) => ticked.includes(t.vehicleId) && t.captureVehicleId === unit)
    .sort(byDueAt)
    .at(0);
}
