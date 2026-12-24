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

// Owns the draft's own lifecycle (FR-OFF-005/006/013/014): the load-on-mount
// resume, its reports to the storage faults (TYRE-339), and the two
// discards. attachedIds and activeKey are state the caller owns
// (CaptureFlow), since the rig composition and entry-handler concerns also
// write them; this hook is handed their setters rather than holding its own
// copies.
export function useDraftLifecycle(
  vehicleId: string,
  setActiveKey: Dispatch<SetStateAction<string | null>>,
  setAttachedIds: Dispatch<SetStateAction<string[] | null>>,
) {
  // The screen's copy of the draft; IndexedDB holds the one a reload finds
  // (FR-OFF-006). A save there can fail, so once capture has started nothing
  // replaces this with the stored one, which may lack a reading.
  const [draft, setDraft] = useState<Draft | null>(null);
  const [resumed, setResumed] = useState(false);
  // The resumed draft's startedAt, for the context reads (U148). A Start does
  // not set it, since a fresh capture is read at now (FR-AUT-005).
  const [resumedStartedAt, setResumedStartedAt] = useState<string | null>(null);
  const [held, setHeld] = useState<Draft | null>(null);
  const [screen, setScreen] = useState<Screen>("start");
  // Bumped by the retry to re-run the draft load (FR-OFF-013): a recovery
  // action is only real if something re-attempts.
  const [storageAttempt, setStorageAttempt] = useState(0);
  // U104: no subject, no draft; and another driver's draft never resumes here.
  const [signInNeeded, setSignInNeeded] = useState(false);
  const [otherDriverHeld, setOtherDriverHeld] = useState(false);
  // Up from leaveEnded until the driver works on what the phone holds now.
  const [endedElsewhere, setEndedElsewhere] = useState(false);
  // The inspection whose discard was tapped here, so a second tap on the
  // button is not taken for another window's (TYRE-543).
  const discarding = useRef<string | null>(null);

  // FR-OFF-006 / NFR-USE-011: a remount is a reload, such as a killed browser,
  // a phone call, or a driver returning after lunch, and it has to find the work.
  useEffect(() => {
    let dropped = false;
    void loadDraft().then(
      (existing) => {
        if (dropped) return;
        draftRead(existing !== undefined);
        setResumedStartedAt(null);
        if (existing && !mayCarry(existing, stampSubject())) {
          // U104: held for its own driver, never resumed or offered for
          // discard under another (FR-OFF-014).
          setOtherDriverHeld(true);
        } else if (existing?.vehicleId === vehicleId) {
          setResumedStartedAt(existing.startedAt);
          setDraft(existing);
          // FR-INS-062: the walk needs its own unit in the list, or the
          // motive has no context and Submit silently does nothing
          // (TYRE-501 #289 M1). First, as the motive leads the walk.
          setAttachedIds(
            existing.observedMemberVehicleIds.includes(vehicleId)
              ? existing.observedMemberVehicleIds
              : [vehicleId, ...existing.observedMemberVehicleIds],
          );
          setScreen("capture");
          // TYRE-148: back into the sheet the driver was typing in, if any.
          setActiveKey(halfEnteredCell(existing));
        } else if (existing) {
          // FR-OFF-014: one draft per device, and it is never silently
          // discarded. Only a person can decide the other one is finished.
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
      // U104: a draft stamped for nobody could never be sent (mayCarry).
      setSignInNeeded(true);
      return;
    }
    setSignInNeeded(false);
    try {
      const { clientUuid } = await startDraft({
        driverSubject,
        vehicleId,
        taskId: init.taskId,
        // Rule 6: stored UTC. The tenant's timezone is applied on the way
        // out, not on the way in.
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
      // No draft was written, so there is nothing to keep open and nothing
      // to send: this is the same standing refusal as a device that would
      // not let the app read one.
      storageRefused();
    }
  }

  // TYRE-323 (U147 B7): "Carry on for this task". The resume's start stays,
  // so the walk-around still says when the inspection began. A failed write
  // leaves the draft on its own task, so the caller keeps the choice open.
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

  // Clears nothing itself: the read it re-runs decides whether the fault
  // stands (storageFaults.ts).
  function retryStorage() {
    setResumed(false);
    setStorageAttempt((n) => n + 1);
  }

  function closeInspection() {
    inspectionEnded();
    setDraft(null);
    setActiveKey(null);
    setAttachedIds(null);
    // A new capture is judged over its own window, so its Start screen
    // reads at now (FR-AUT-005).
    setResumedStartedAt(null);
    setScreen("start");
  }

  // Another window sent or discarded the inspection on screen. The read this
  // re-runs shows what the phone holds now: another inspection, or none.
  function leaveEnded() {
    closeInspection();
    setEndedElsewhere(true);
    retryStorage();
  }

  // TYRE-146: the only way out of a wrong-vehicle Start. Everything the
  // driver typed for that vehicle goes with it, which is why ConfirmDiscard
  // is told the number, and the device is then free to start this one.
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
