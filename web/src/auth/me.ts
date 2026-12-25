import { ApiError, apiGet } from "../api/client";
import { lastKnownSubject, rememberTenant } from "../api/token";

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
  currency?: string;
  pressureUnit?: string;
  distanceUnit?: string;
}

function refusedByApi(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401 && error.code === null;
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
  rememberTenant(me.tenantId, subject);
  return me;
}
