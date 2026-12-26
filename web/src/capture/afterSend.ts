import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";

import { getDevTenantId } from "../api/devTenant";
import { useActor } from "../auth/actorContext";
import { takeAnsweredTasksOff } from "../driver/driver.data";
import { dashboardRefreshKeys } from "../fleet/unit/queryKeys";
import { captureContextsOf } from "./captureContext";
import { onInspectionSent } from "./outbox";
import type { SubmitPayload } from "./payload";

function readAgain(client: QueryClient, sent: SubmitPayload, timeZone: string): void {
  const contexts = [sent.vehicle_id, ...sent.observed_member_vehicle_ids].map(captureContextsOf);
  const figures = dashboardRefreshKeys(getDevTenantId() ?? "default");
  const markStale = () => {
    for (const queryKey of contexts) {
      void client.invalidateQueries({ queryKey, refetchType: "none" });
    }
    for (const queryKey of figures) {
      void client.invalidateQueries({ queryKey }, { cancelRefetch: false });
    }
  };
  const begunBeforeTheSend = [...contexts, ...figures].flatMap((queryKey) =>
    client.getQueryCache().findAll({ queryKey, fetchStatus: "fetching" }),
  );
  void takeAnsweredTasksOff(client, sent, timeZone);
  markStale();
  for (const query of begunBeforeTheSend) void query.promise?.then(markStale, markStale);
}

export function useReadAgainAfterSend(): void {
  const client = useQueryClient();
  const timeZone = useActor()?.timezone ?? "UTC";
  useEffect(
    () => onInspectionSent((sent) => readAgain(client, sent, timeZone)),
    [client, timeZone],
  );
}
