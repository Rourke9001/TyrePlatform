import { useEffect } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";

import { getDevTenantId } from "../api/devTenant";
import { useActor } from "../auth/actorContext";
import { takeAnsweredTasksOff } from "../driver/driver.data";
import {
  dashboardRefreshKeys,
  exceptionRecordPrefix,
  observationsKey,
  tripBlockersPrefix,
  tyreDifferencesKey,
  tyreHistoryPrefix,
  unitConditionPrefix,
  unitInspectionPrefix,
  unitInspectionsPrefix,
  unitPrefix,
  unitTasksPrefix,
} from "../fleet/unit/queryKeys";
import { captureContextsOf } from "./captureContext";
import { onInspectionSent } from "./outbox";
import type { SubmitPayload } from "./payload";

function readAgain(client: QueryClient, sent: SubmitPayload, timeZone: string | null): void {
  const contexts = [sent.vehicle_id, ...sent.observed_member_vehicle_ids].map(captureContextsOf);
  const tenantKey = getDevTenantId() ?? "default";
  const officeReads = [
    ...dashboardRefreshKeys(tenantKey),
    exceptionRecordPrefix(tenantKey),
    unitPrefix(),
    unitConditionPrefix(),
    unitInspectionsPrefix(),
    unitInspectionPrefix(),
    unitTasksPrefix(),
    tripBlockersPrefix(),
    tyreHistoryPrefix(tenantKey),
    observationsKey(tenantKey),
    tyreDifferencesKey(tenantKey),
  ];
  const markStale = () => {
    for (const queryKey of contexts) {
      void client.invalidateQueries({ queryKey, refetchType: "none" });
    }
    for (const queryKey of officeReads) {
      void client.invalidateQueries({ queryKey }, { cancelRefetch: false });
    }
  };
  const begunBeforeTheSend = [...contexts, ...officeReads].flatMap((queryKey) =>
    client.getQueryCache().findAll({ queryKey, fetchStatus: "fetching" }),
  );
  void takeAnsweredTasksOff(client, sent, timeZone);
  markStale();
  for (const query of begunBeforeTheSend) void query.promise?.then(markStale, markStale);
}

export function useReadAgainAfterSend(): void {
  const client = useQueryClient();
  const timeZone = useActor()?.timezone ?? null;
  useEffect(
    () => onInspectionSent((sent) => readAgain(client, sent, timeZone)),
    [client, timeZone],
  );
}
