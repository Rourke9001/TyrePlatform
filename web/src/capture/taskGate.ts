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

export function captureUnit(t: MyTask): string {
  return t.captureVehicleId ?? t.vehicleId;
}

export function taskPath(t: MyTask): string {
  return `/capture/${captureUnit(t)}?taskId=${t.id}`;
}

export function openForUnit(
  tasks: readonly MyTask[],
  taskId: string | null,
  unit: string,
): MyTask | undefined {
  if (taskId === null) return undefined;
  return tasks.find((t) => t.id === taskId && captureUnit(t) === unit);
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
  const mine = tasks.filter((t) => captureUnit(t) === unit || t.vehicleId === unit);
  if (mine.length === 0) return { kind: "nothing-due" };
  if (mine.length > 1) {
    return {
      kind: "pick",
      tasks: [...mine].sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt)),
    };
  }
  const only = mine[0];
  return captureUnit(only) === unit
    ? { kind: "start", task: only }
    : { kind: "forward", task: only };
}

export function citedTask(input: {
  linkTask: MyTask | undefined;
  tasks: readonly MyTask[];
  unit: string;
  ticked: readonly string[];
}): MyTask | undefined {
  const { linkTask, tasks, unit, ticked } = input;
  if (linkTask !== undefined && ticked.includes(linkTask.vehicleId)) return linkTask;
  let best: MyTask | undefined;
  for (const t of tasks) {
    if (!ticked.includes(t.vehicleId) || captureUnit(t) !== unit) continue;
    if (best === undefined || Date.parse(t.dueAt) < Date.parse(best.dueAt)) best = t;
  }
  return best;
}
