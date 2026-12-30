import { useActor } from "../auth/actorContext";
import { tenantDayIso } from "./tenantTime";
import { useLastShownAt } from "./useLastShownAt";

export function useTenantToday(): string {
  const timeZone = useActor()?.timezone ?? "UTC";
  return tenantDayIso(useLastShownAt(), timeZone);
}
