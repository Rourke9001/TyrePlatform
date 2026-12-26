import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";

import { getDevTenantId } from "../api/devTenant";
import { myTasksQuery, takeTaskOff } from "../driver/driver.data";
import { dashboardRefreshKeys } from "../fleet/unit/queryKeys";
import { captureContextsOf } from "./captureContext";
import { onInspectionSent } from "./outbox";
import type { SubmitPayload } from "./payload";

function readAgain(client: QueryClient, sent: SubmitPayload): void {
  const contexts = [sent.vehicle_id, ...sent.observed_member_vehicle_ids].map(captureContextsOf);
  const lists = [...dashboardRefreshKeys(getDevTenantId() ?? "default"), myTasksQuery().queryKey];
  const markStale = () => {
    for (const queryKey of contexts) {
      void client.invalidateQueries({ queryKey, refetchType: "none" });
    }
    for (const queryKey of lists) {
      void client.invalidateQueries({ queryKey }, { cancelRefetch: false });
    }
  };
  const begunBeforeTheSend = [...contexts, ...lists].flatMap((queryKey) =>
    client.getQueryCache().findAll({ queryKey, fetchStatus: "fetching" }),
  );
  takeTaskOff(client, sent.task_id);
  markStale();
  for (const query of begunBeforeTheSend) void query.promise?.then(markStale, markStale);
}

export function useReadAgainAfterSend(): void {
  const client = useQueryClient();
  useEffect(() => onInspectionSent((sent) => readAgain(client, sent)), [client]);
}
