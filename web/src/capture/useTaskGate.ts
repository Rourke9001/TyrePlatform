import { useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { myTasksQuery, type MyTask } from "../driver/driver.data";
import type { Draft } from "./draft";
import { gateFor, openForUnit, type Gate, type TasksRead } from "./taskGate";

const NO_TASKS: readonly MyTask[] = [];

export function useTaskGate(args: {
  vehicleId: string;
  linkTaskId: string | null;
  scoped: boolean;
  resumedDraft: Draft | null;
}): {
  gate: Gate;
  tasks: readonly MyTask[];
  linkTask: MyTask | undefined;
  tasksError: unknown;
  reload: () => void;
  settle: () => void;
} {
  const { vehicleId, linkTaskId, scoped, resumedDraft } = args;
  const query = useQuery({ ...myTasksQuery(), enabled: scoped });

  let read: TasksRead;
  if (query.data !== undefined) read = query.data;
  else if (query.isError) read = "failed";
  else if (resumedDraft !== null && (query.fetchStatus === "paused" || query.failureCount > 0)) {
    read = "failed";
  } else read = "pending";
  const tasks = typeof read === "string" ? NO_TASKS : read;

  const computed: Gate = scoped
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
    linkTask: gate.kind === "start" ? gate.task : openForUnit(tasks, linkTaskId, vehicleId),
    tasksError: query.error,
    reload: () => void query.refetch(),
    settle: () => setLatch({ key, gate: { kind: "resume" } }),
  };
}
