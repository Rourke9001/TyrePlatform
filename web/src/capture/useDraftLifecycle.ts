import { useEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";

import type { CaptureContext } from "./captureContext";
import type { Draft, RecordedWarning } from "./draft";
import { InspectionEnded, loadDraft, repointTask, saveHeader, startDraft } from "./draft";
import { stampSubject } from "../api/token";
import { discardDraft } from "./photoQueue";
import { mayCarry } from "./sendRules";
import { halfEnteredCell } from "./payload";
import { draftRead, inspectionEnded, storageRefused, writeFailed } from "./storageFaults";

export type Screen = "start" | "capture" | "review" | "done";

export function useDraftLifecycle(
  vehicleId: string,
  setActiveKey: Dispatch<SetStateAction<string | null>>,
  setAttachedIds: Dispatch<SetStateAction<string[] | null>>,
) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [resumed, setResumed] = useState(false);
  const [resumedStartedAt, setResumedStartedAt] = useState<string | null>(null);
  const [held, setHeld] = useState<Draft | null>(null);
  const [screen, setScreen] = useState<Screen>("start");
  const [storageAttempt, setStorageAttempt] = useState(0);
  const [signInNeeded, setSignInNeeded] = useState(false);
  const [otherDriverHeld, setOtherDriverHeld] = useState(false);
  const [endedElsewhere, setEndedElsewhere] = useState(false);
  const discarding = useRef<string | null>(null);

  useEffect(() => {
    let dropped = false;
    void loadDraft().then(
      (existing) => {
        if (dropped) return;
        draftRead(existing !== undefined);
        setResumedStartedAt(null);
        if (existing && !mayCarry(existing, stampSubject())) {
          setOtherDriverHeld(true);
        } else if (existing?.vehicleId === vehicleId) {
          setResumedStartedAt(existing.startedAt);
          setDraft(existing);
          setAttachedIds(
            existing.observedMemberVehicleIds.includes(vehicleId)
              ? existing.observedMemberVehicleIds
              : [vehicleId, ...existing.observedMemberVehicleIds],
          );
          setScreen("capture");
          setActiveKey(halfEnteredCell(existing));
        } else if (existing) {
          setHeld(existing);
        }
        setResumed(true);
      },
      () => {
        if (dropped) return;
        storageRefused();
        setResumed(true);
      },
    );
    return () => {
      dropped = true;
    };
  }, [vehicleId, storageAttempt, setActiveKey, setAttachedIds]);

  async function startDraftAndAdvance(
    ctx: CaptureContext,
    init: {
      odometerKm: number | null;
      observedMemberVehicleIds: string[];
      warnings: RecordedWarning[];
      taskId: string | null;
    },
  ) {
    const driverSubject = stampSubject();
    if (driverSubject === null) {
      setSignInNeeded(true);
      return;
    }
    setSignInNeeded(false);
    try {
      const { clientUuid } = await startDraft({
        driverSubject,
        vehicleId,
        taskId: init.taskId,
        startedAt: new Date().toISOString(),
        fleetNumber: ctx.fleetNumber,
        combinationId: ctx.combination?.id ?? null,
        observedMemberVehicleIds: init.observedMemberVehicleIds,
      });
      await saveHeader(clientUuid, { odometerKm: init.odometerKm, warnings: init.warnings });
      setDraft((await loadDraft()) ?? null);
      setEndedElsewhere(false);
      setScreen("capture");
    } catch {
      storageRefused();
    }
  }

  async function carryOn(clientUuid: string, taskId: string): Promise<boolean> {
    try {
      await repointTask(clientUuid, taskId);
      setDraft((d) => (d ? { ...d, taskId } : d));
      return true;
    } catch (error) {
      if (error instanceof InspectionEnded) leaveEnded();
      else writeFailed();
      return false;
    }
  }

  function retryStorage() {
    setResumed(false);
    setStorageAttempt((n) => n + 1);
  }

  function closeInspection() {
    inspectionEnded();
    setDraft(null);
    setActiveKey(null);
    setAttachedIds(null);
    setResumedStartedAt(null);
    setScreen("start");
  }

  function leaveEnded() {
    closeInspection();
    setEndedElsewhere(true);
    retryStorage();
  }

  function discardHeld(clientUuid: string) {
    void discardDraft(clientUuid).then(
      () => {
        inspectionEnded();
        setHeld(null);
      },
      (error: unknown) => {
        if (error instanceof InspectionEnded) {
          setHeld(null);
          retryStorage();
        } else writeFailed();
      },
    );
  }

  function discardCurrent(clientUuid: string) {
    if (discarding.current === clientUuid) return;
    discarding.current = clientUuid;
    void discardDraft(clientUuid).then(
      () => {
        closeInspection();
        setEndedElsewhere(false);
      },
      (error: unknown) => {
        discarding.current = null;
        if (error instanceof InspectionEnded) leaveEnded();
        else writeFailed();
      },
    );
  }

  return {
    draft,
    setDraft,
    resumed,
    resumedStartedAt,
    held,
    screen,
    setScreen,
    signInNeeded,
    otherDriverHeld,
    endedElsewhere,
    dismissEnded: () => setEndedElsewhere(false),
    leaveEnded,
    startDraftAndAdvance,
    carryOn,
    retryStorage,
    discardHeld,
    discardCurrent,
  };
}
