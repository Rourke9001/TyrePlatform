import { getDevTenantId } from "../api/devTenant";
import { FIVE_MINUTES } from "../api/queryClient";
import type { Loadable } from "../office/Load";
import { fetchMe, type Me } from "./me";

export const ACCOUNT = "me";

export const account = (): Loadable<Me> => ({
  what: "your account",
  queryKey: [ACCOUNT, getDevTenantId() ?? "default"],
  queryFn: fetchMe,
  staleTime: FIVE_MINUTES,
});
