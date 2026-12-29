import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import { ActorContext, failureOf, type ActorState, type AuthFailure } from "./actorContext";
import { fetchMe, type Me } from "./me";
import { getDevTenantId } from "../api/devTenant";
import { FIVE_MINUTES } from "../api/queryClient";
import { lastKnownSubject, SUBJECT_KEY } from "../api/token";
import { allCaptureContexts } from "../capture/captureContext";

const ME = "me";

interface Seen {
  person: string;
  rights: string;
}

const seenIn = (me: Me): Seen => ({
  person: `${me.tenantId} ${me.userId}`,
  rights: JSON.stringify([me.role, me.scope, [...me.depots].sort()]),
});

function throwRowsAway(client: QueryClient, samePerson: boolean): void {
  const kept = samePerson ? [ME, allCaptureContexts()[0]] : [ME];
  void client.resetQueries({ predicate: ({ queryKey }) => !kept.includes(String(queryKey[0])) });
  if (samePerson) void client.invalidateQueries({ queryKey: allCaptureContexts() });
}

function useOnePersonsRows(me: Me | undefined): void {
  const client = useQueryClient();
  const seen = useRef<Seen | null>(null);
  useEffect(() => {
    let subject = lastKnownSubject();
    const onStorage = ({ key, newValue }: StorageEvent) => {
      if (key !== SUBJECT_KEY || newValue === null || newValue === subject) return;
      subject = newValue;
      seen.current = null;
      void client.resetQueries();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [client]);
  useEffect(() => {
    if (me === undefined) return;
    const before = seen.current;
    const now = seenIn(me);
    seen.current = now;
    if (before === null) return;
    const samePerson = before.person === now.person;
    if (!samePerson || before.rights !== now.rights) throwRowsAway(client, samePerson);
  }, [client, me]);
}

export function ActorProvider({ children }: { children: ReactNode }) {
  const query = useQuery({
    queryKey: [ME, getDevTenantId() ?? "default"],
    queryFn: fetchMe,
    staleTime: FIVE_MINUTES,
  });
  useOnePersonsRows(query.data);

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
