import { ApiError, apiGet } from "../api/client";
import { lastKnownSubject, rememberAccount } from "../api/token";

export interface Me {
  userId: string;
  displayName: string;
  role: string;
  capabilities: string[];
  depots: string[];
  scope: string;
  timezone: string;
  displayCodePolicy: string;
  tenantId: string;
  currency: string;
  pressureUnit: string;
  distanceUnit: string;
}

export const startsOnMy = (me: Me): boolean => !me.capabilities.includes("ViewFleet");

function refusedByApi(error: unknown): boolean {
  return error instanceof ApiError && error.code === "token_refused";
}

export async function fetchMe(): Promise<Me> {
  const subject = lastKnownSubject();
  let me: Me;
  try {
    me = await apiGet<Me>("/api/me");
  } catch (error) {
    if (!refusedByApi(error)) throw error;
    me = await apiGet<Me>("/api/me");
  }
  rememberAccount({ tenantId: me.tenantId, startsOnMy: startsOnMy(me) }, subject);
  return me;
}
