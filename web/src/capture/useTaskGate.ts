import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { failureSoFar } from "../api/answerOf";
import { askNow } from "../api/fetchNow";
import { myTasksQuery, useMyTasks, type MyTask } from "../driver/driver.data";
import type { Draft } from "./draft";
import { gateFor, openForUnit, type Gate, type TasksRead } from "./taskGate";

const NO_TASKS: readonly MyTask[] = [];

export function useTaskGate(args: {
  vehicleId: string;
  linkTaskId: string | null;
  needsTask: boolean;
  resumedDraft: Draft | null;
}): {
  gate: Gate;
  tasks: readonly MyTask[];
  preferredTask: MyTask | undefined;
  tasksError: unknown;
  reload: () => void;
  settle: () => void;
} {
  const { vehicleId, linkTaskId, needsTask, resumedDraft } = args;
  const client = useQueryClient();
  const query = useMyTasks(needsTask);
  const failure = failureSoFar(query);

  let read: TasksRead;
  if (query.data !== undefined) read = query.data;
  else if (failure !== null || (resumedDraft !== null && query.failureCount > 0)) read = "failed";
  else read = "pending";
  const tasks = typeof read === "string" ? NO_TASKS : read;

  const computed: Gate = needsTask
    ? gateFor({ unit: vehicleId, linkTaskId, draft: resumedDraft, tasks: read })
    : { kind: "resume" };

  const key = linkTaskId ?? "";
  const [latch, setLatch] = useState<{ key: string; gate: Gate } | null>(null);
  let gate = computed;
  if (resumedDraft === null) {
    if (latch !== null) setLatch(null);
  } else if (latch !== null && latch.key === key) {
    gate = latch.gate;
  } else if (computed.kind === "resume" || computed.kind === "choose") {
    setLatch({ key, gate: computed });
  }

  return {
    gate,
    tasks,
    preferredTask: gate.kind === "start" ? gate.task : openForUnit(tasks, linkTaskId, vehicleId),
    tasksError: failure,
    reload: () => void askNow(client, myTasksQuery().queryKey),
    settle: () => setLatch({ key, gate: { kind: "resume" } }),
  };
}
