import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { Dispatch, SetStateAction } from "react";

import { askNow } from "../api/fetchNow";
import { useFailures } from "../api/useFailure";
import { useActor } from "../auth/actorContext";
import type { CaptureContext } from "./captureContext";
import { captureContextKey, captureContextQuery, draftContextQuery } from "./captureContext";

export function useRigComposition({
  motive,
  vehicleId,
  draftLoaded,
  attachedIds,
  setAttachedIds,
  resumedStartedAt,
  holding,
  draftStartedAt,
  draftCombinationId,
}: {
  motive: CaptureContext | undefined;
  vehicleId: string;
  draftLoaded: boolean;
  attachedIds: string[] | null;
  setAttachedIds: Dispatch<SetStateAction<string[] | null>>;
  resumedStartedAt: string | undefined;
  holding: boolean;
  draftStartedAt: string | undefined;
  draftCombinationId: string | null | undefined;
}) {
  const [held, setHeld] = useState<ReadonlyMap<string, CaptureContext> | null>(null);
  const units = holding ? held : null;
  const shownMotive = units?.get(vehicleId) ?? motive;

  const seededIds = shownMotive
    ? (shownMotive.combination?.members.map((m) => m.vehicleId) ?? [shownMotive.vehicleId])
    : null;
  const tickedIds =
    resumedStartedAt === undefined && attachedIds !== null && seededIds !== null
      ? attachedIds.filter((id) => seededIds.includes(id))
      : attachedIds;
  const confirmedIds = tickedIds ?? (draftLoaded ? seededIds : null);

  const draftRigDiffers =
    resumedStartedAt !== undefined &&
    draftCombinationId !== undefined &&
    shownMotive !== undefined &&
    (shownMotive.combination?.id ?? null) !== draftCombinationId;
  const resumedOrder = confirmedIds ?? [];
  const order = draftRigDiffers ? resumedOrder : recordedOrder(shownMotive, resumedOrder);
  const memberIds = confirmedIds !== null && order.length === 0 ? [vehicleId] : order;
  const client = useQueryClient();
  const timeZone = useActor()?.timezone ?? "UTC";
  const memberQueries = useQueries({
    queries: memberIds.map((id) => captureContextQuery(client, id, timeZone, resumedStartedAt)),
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
    holding || resumedStartedAt !== undefined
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
  const failures = useFailures(memberQueries);
  const failedMembers = memberQueries.flatMap(({ data }, i) => {
    const error = failures[i];
    return data !== undefined || error === null ? [] : [{ id: memberIds[i], error }];
  });
  const membersError = failedMembers.find(({ id }) => !units?.has(id))?.error ?? null;
  const membersRefreshing = memberQueries.some(
    (q) => q.data !== undefined && q.isStale && q.isFetching,
  );
  const refetchMembers = () => {
    for (const { id } of failedMembers) {
      void askNow(client, captureContextKey(id, resumedStartedAt));
    }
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

function recordedOrder(motive: CaptureContext | undefined, ids: string[]): string[] {
  return [...(motive?.combination?.members ?? [])]
    .sort((a, b) => a.sequence - b.sequence)
    .map((m) => m.vehicleId)
    .filter((id) => ids.includes(id));
}
