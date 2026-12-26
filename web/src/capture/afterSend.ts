import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";

import { getDevTenantId } from "../api/devTenant";
import { myTasksQuery } from "../driver/driver.data";
import { dashboardRefreshKeys } from "../fleet/unit/queryKeys";
import { captureContextsOf } from "./captureContext";
import { onInspectionSent } from "./outbox";
import type { SubmitPayload } from "./payload";

function readAgain(client: QueryClient, sent: SubmitPayload): void {
  const units = [sent.vehicle_id, ...sent.observed_member_vehicle_ids];
  const changed = [
    ...units.map(captureContextsOf),
    ...dashboardRefreshKeys(getDevTenantId() ?? "default"),
    myTasksQuery().queryKey,
  ];
  const markStale = () => {
    for (const queryKey of changed) {
      void client.invalidateQueries({ queryKey, refetchType: "none" });
    }
    void client.refetchQueries({ queryKey: myTasksQuery().queryKey, type: "active" });
  };
  const begunBeforeTheSend = changed.flatMap((queryKey) =>
    client.getQueryCache().findAll({ queryKey, fetchStatus: "fetching" }),
  );
  markStale();
  for (const query of begunBeforeTheSend) void query.promise?.then(markStale, markStale);
}

export function useReadAgainAfterSend(): void {
  const client = useQueryClient();
  useEffect(() => onInspectionSent((sent) => readAgain(client, sent)), [client]);
}
