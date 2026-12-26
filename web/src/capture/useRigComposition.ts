import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { Dispatch, SetStateAction } from "react";

import { useActor } from "../auth/actorContext";
import type { CaptureContext } from "./captureContext";
import { captureContextKey, captureContextQuery, draftContextQuery } from "./captureContext";

export function useRigComposition(
  motive: CaptureContext | undefined,
  vehicleId: string,
  draftLoaded: boolean,
  attachedIds: string[] | null,
  setAttachedIds: Dispatch<SetStateAction<string[] | null>>,
  startedAt: string | undefined,
  holding: boolean,
  draftStartedAt: string | undefined,
  draftCombinationId: string | null | undefined,
) {
  const [held, setHeld] = useState<ReadonlyMap<string, CaptureContext> | null>(null);
  const units = holding ? held : null;
  const shownMotive = units?.get(vehicleId) ?? motive;

  const seededIds = shownMotive
    ? (shownMotive.combination?.members.map((m) => m.vehicleId) ?? [shownMotive.vehicleId])
    : null;
  const tickedIds =
    startedAt === undefined && attachedIds !== null && seededIds !== null
      ? attachedIds.filter((id) => seededIds.includes(id))
      : attachedIds;
  const confirmedIds = tickedIds ?? (draftLoaded ? seededIds : null);

  const memberIds = memberOrder(
    shownMotive,
    confirmedIds,
    vehicleId,
    startedAt === undefined ? undefined : draftCombinationId,
  );
  const client = useQueryClient();
  const timeZone = useActor()?.timezone ?? "UTC";
  const memberQueries = useQueries({
    queries: memberIds.map((id) => captureContextQuery(client, id, timeZone, startedAt)),
  });

  function take(base: ReadonlyMap<string, CaptureContext> | null) {
    const taken = new Map<string, CaptureContext>();
    if (motive !== undefined) taken.set(vehicleId, motive);
    for (const [i, id] of memberIds.entries()) {
      const data = memberQueries[i].data;
      if (data !== undefined) taken.set(id, data);
    }
    return new Map([...taken, ...(base ?? [])]);
  }

  if (holding) {
    const next = take(units);
    if (next.size > (units?.size ?? 0)) setHeld(next);
  }

  useEffect(() => {
    if (units === null || draftStartedAt === undefined) return;
    for (const [id, ctx] of units) {
      void client
        .ensureQueryData({
          ...draftContextQuery(client, id, draftStartedAt),
          initialData: ctx,
        })
        .catch(() => undefined);
    }
  }, [units, draftStartedAt, client]);

  const staleOnStart =
    holding || startedAt !== undefined
      ? ""
      : memberIds
          .filter((_, i) => {
            const { data, isStale, isError } = memberQueries[i];
            return data !== undefined && isStale && !isError;
          })
          .join(" ");
  useEffect(() => {
    if (staleOnStart === "") return;
    for (const id of staleOnStart.split(" ")) {
      void client.refetchQueries(
        { queryKey: captureContextKey(id), exact: true },
        { cancelRefetch: false },
      );
    }
  }, [staleOnStart, client]);

  const loaded = memberIds
    .map((id, i) => units?.get(id) ?? memberQueries[i].data)
    .filter((c): c is CaptureContext => c !== undefined);
  const contexts = loaded.length === memberIds.length && memberIds.length > 0 ? loaded : null;
  const membersError =
    memberQueries.find((q, i) => q.isError && q.data === undefined && !units?.has(memberIds[i]))
      ?.error ?? null;
  const membersRefreshing = memberQueries.some(
    (q) => q.data !== undefined && q.isStale && q.isFetching,
  );
  const refetchMembers = () => {
    for (const q of memberQueries) if (q.isError && q.data === undefined) void q.refetch();
  };

  const staleMembers = memberQueries.flatMap((q, i) =>
    memberIds[i] !== vehicleId && q.isError && q.data !== undefined
      ? [{ error: q.error, copyAt: q.dataUpdatedAt }]
      : [],
  );
  const refetchStaleMembers = () => {
    for (const [i, q] of memberQueries.entries()) {
      if (memberIds[i] !== vehicleId && q.isError && q.data !== undefined) void q.refetch();
    }
  };

  function hold() {
    setHeld(take(null));
  }

  function toggleAttached(id: string) {
    setAttachedIds((ids) => {
      const current = ids ?? seededIds ?? [vehicleId];
      return current.includes(id) ? current.filter((x) => x !== id) : [...current, id];
    });
  }

  return {
    confirmedIds,
    seededIds,
    contexts,
    heldMotive: units?.get(vehicleId),
    membersError,
    membersRefreshing,
    refetchMembers,
    staleMembers,
    refetchStaleMembers,
    toggleAttached,
    hold,
  };
}

function memberOrder(
  motive: CaptureContext | undefined,
  attachedIds: string[] | null,
  vehicleId: string,
  draftRig: string | null | undefined,
): string[] {
  if (attachedIds === null) return [];
  if (attachedIds.length === 0) return [vehicleId];
  if (draftRig !== undefined && motive && (motive.combination?.id ?? null) !== draftRig) {
    return attachedIds;
  }
  const members = motive?.combination?.members;
  if (!members) return [vehicleId];
  const ordered = [...members]
    .sort((a, b) => a.sequence - b.sequence)
    .map((m) => m.vehicleId)
    .filter((id) => attachedIds.includes(id));
  return ordered.length > 0 ? ordered : [vehicleId];
}
