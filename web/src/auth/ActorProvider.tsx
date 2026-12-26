import type { ReactNode } from "react";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { ActorContext, failureOf, type ActorState, type AuthFailure } from "./actorContext";
import { fetchMe } from "./me";
import { retryQuery } from "../api/apiError";
import { getDevTenantId } from "../api/devTenant";

export function ActorProvider({ children }: { children: ReactNode }) {
  const query = useQuery({
    queryKey: ["me", getDevTenantId() ?? "default"],
    queryFn: fetchMe,
    staleTime: 5 * 60 * 1000,
    retry: retryQuery,
  });

  const named = failureOf(query.error);
  const [held, setHeld] = useState<AuthFailure>(null);
  if (query.data !== undefined) {
    if (held !== null) setHeld(null);
  } else if (named !== null && named !== held) {
    setHeld(named);
  }

  const { data, isPending } = query;
  const value = useMemo<ActorState>(() => {
    if (data !== undefined) return { status: "signed-in", actor: data };
    if (isPending && held === null) return { status: "loading" };
    return { status: "failed", failure: named ?? held };
  }, [data, isPending, named, held]);

  return <ActorContext value={value}>{children}</ActorContext>;
}
