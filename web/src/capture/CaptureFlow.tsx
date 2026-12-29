import type { ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Navigate } from "react-router";

import { answerOf, failureSoFar } from "../api/answerOf";
import { ApiError, type ErrorCode } from "../api/apiError";
import { askNow } from "../api/fetchNow";
import { bearerMode, stampSubject } from "../api/token";
import { ACCESS_COPY, failureOf, SIGN_IN_UNAVAILABLE, useActor } from "../auth/actorContext";
import { SignInButton } from "../auth/SignInButton";
import { Button } from "../ui/Button";
import { inertOutside } from "../ui/inertOutside";

import { CaptureDiagram } from "./CaptureDiagram";
import { BackToWork, CaptureDone } from "./CaptureDone";
import { CaptureReview } from "./CaptureReview";
import { CaptureStart } from "./CaptureStart";
import { ConfirmDiscard } from "./ConfirmDiscard";
import type { CellKey, RecordedWarning } from "./draft";
import { resumeCapturePath, InspectionEnded, saveHeader } from "./draft";
import { captureContextKey, TreadStepUnknown, useCaptureContext } from "./captureContext";
import { attemptSend, heldBy, listOutbox, submitDraft } from "./outbox";
import { flushPhotos } from "./photoQueue";
import { mayCarry } from "./sendRules";
import { lostWords, draftLostWords } from "./lostWords";
import { appVersion, deviceId } from "./payload";
import { PositionSheet } from "./PositionSheet";
import { deriveProgress } from "./rig";
import { useTenantDate, useTenantInstant } from "../time/tenantTime";
import { useRecordTitle } from "../shell/pageTitle";
import { useUnitLabels } from "../units/units";
import { useDraftLifecycle } from "./useDraftLifecycle";
import { useUnitSummary } from "./useUnitSummary";
import { useEntryHandlers } from "./useEntryHandlers";
import { inspectionEnded, useStorageFaults, writeFailed } from "./storageFaults";
import { useRigComposition } from "./useRigComposition";
import { citedTask, taskPath } from "./taskGate";
import { TaskPick } from "./TaskPick";
import { TaskChoice } from "./TaskChoice";
import { useTaskGate } from "./useTaskGate";
import "./capture.css";

interface Outcome {
  state: "sent" | "queued" | "failed";
  lastCode: ErrorCode | null;
  lastStatus: number | null;
  stampHeld: boolean;
  afterFault?: boolean;
}

async function queueOutcome(clientUuid: string): Promise<Outcome> {
  const still = (await listOutbox()).find((e) => e.clientUuid === clientUuid);
  return still === undefined
    ? { state: "sent", lastCode: null, lastStatus: null, stampHeld: false }
    : {
        state: still.state === "failed" ? "failed" : "queued",
        lastCode: still.lastCode,
        lastStatus: still.lastStatus,
        stampHeld: !mayCarry(still, stampSubject()),
      };
}

async function outcomeAfterFault(clientUuid: string): Promise<Outcome> {
  const waiting: Outcome = {
    state: "queued",
    lastCode: null,
    lastStatus: null,
    stampHeld: false,
    afterFault: true,
  };
  try {
    const known = await queueOutcome(clientUuid);
    if (known.state !== "queued") return known;
    return known.stampHeld || heldBy(known.lastStatus, known.lastCode) !== null ? known : waiting;
  } catch {
    return waiting;
  }
}

function refusalWords(error: unknown, what: string): string | null {
  if (!(error instanceof ApiError) || answerOf(error) !== "refused") return null;
  if (error.code === "tenant_inactive") return ACCESS_COPY["tenant-inactive"].body;
  if (error.code === "not_provisioned") return ACCESS_COPY["not-set-up"].body;
  return `You do not have permission to inspect ${what}. Ask your fleet office to check you are assigned to it.`;
}

function settingWords(error: unknown): string | null {
  if (error instanceof TreadStepUnknown) {
    return "This app cannot enter treads in the step your fleet has set. Ask your fleet office to change it.";
  }
  if (error instanceof ApiError && error.code === "TY005") {
    return "Your fleet is missing a setting that inspections need. Ask your fleet office to call support.";
  }
  return null;
}

type Answer =
  { kind: "refused" | "setting" | "unavailable"; said: string } | { kind: "signed-out" | "signal" };

function captureAnswer(error: unknown, refused: string): Answer {
  const refusal = refusalWords(error, refused);
  if (refusal !== null) return { kind: "refused", said: refusal };
  const setting = settingWords(error);
  if (setting !== null) return { kind: "setting", said: setting };
  if (error instanceof ApiError && error.code === "auth_unavailable") {
    return { kind: "unavailable", said: SIGN_IN_UNAVAILABLE };
  }
  return { kind: failureOf(error) === "signed-out" ? "signed-out" : "signal" };
}

function memberErrorReloadWontClear(stale: readonly { error: unknown }[]): unknown {
  const first = (kind: Answer["kind"]) =>
    stale.find((m) => captureAnswer(m.error, "a unit on this rig").kind === kind);
  return (first("refused") ?? first("setting") ?? first("unavailable") ?? stale[0])?.error;
}

function AnswerControls({
  answer,
  reloadLabel,
  onReload,
  emphasis,
}: {
  answer: Answer;
  reloadLabel: string;
  onReload: () => void;
  emphasis: "primary" | "secondary";
}) {
  const block = emphasis === "primary";
  if (answer.kind === "refused") return <BackToWork block={block} />;
  if (answer.kind === "unavailable") {
    return (
      <Button
        variant={emphasis}
        size="glove"
        block={block}
        onClick={() => window.location.reload()}
      >
        Try again
      </Button>
    );
  }
  const signedOut = answer.kind === "signed-out";
  return (
    <>
      {signedOut && bearerMode() && <SignInButton label="Sign in" />}
      <Button
        variant={signedOut ? "secondary" : emphasis}
        size="glove"
        block={block}
        onClick={onReload}
      >
        {reloadLabel}
      </Button>
    </>
  );
}

function RefreshNotice({
  error,
  refused,
  subject,
  copyAt,
  reloadLabel,
  onReload,
}: {
  error: unknown;
  refused: string;
  subject: string;
  copyAt: number;
  reloadLabel: string;
  onReload: () => void;
}) {
  const tenantDate = useTenantDate();
  const answer = captureAnswer(error, refused);
  const shows = `Showing the copy from ${tenantDate(new Date(copyAt))}.`;
  let sentence: string;
  if ("said" in answer) {
    sentence = `${answer.said} ${shows}`;
  } else if (answer.kind === "signed-out") {
    sentence = `Sign in to refresh ${subject}. ${shows}`;
  } else {
    sentence = `Could not refresh ${subject}. ${shows} Find signal, then reload.`;
  }
  return (
    <div className="cap-alert cap-alert--caution cap-banner">
      <p role="status" className="cap-banner-msg">
        {sentence}
      </p>
      <AnswerControls
        answer={answer}
        reloadLabel={reloadLabel}
        onReload={onReload}
        emphasis="secondary"
      />
    </div>
  );
}

function LoadFailure({
  error,
  refused,
  loading,
  saved,
  reloadLabel,
  onReload,
  wayBack = false,
}: {
  error: unknown;
  refused: string;
  loading: string;
  saved: boolean;
  reloadLabel: string;
  onReload: () => void;
  wayBack?: boolean;
}) {
  const answer = captureAnswer(error, refused);
  const reason =
    "said" in answer
      ? answer.said
      : answer.kind === "signed-out"
        ? `Sign in to load ${loading}.`
        : `Could not load ${loading}. Find signal and try again.`;
  return (
    <section className="cap-screen">
      <p role="alert" className="cap-alert cap-alert--stop">
        {reason}
        {saved && " Your readings are saved."}
      </p>
      <AnswerControls
        answer={answer}
        reloadLabel={reloadLabel}
        onReload={onReload}
        emphasis="primary"
      />
      {wayBack && answer.kind !== "refused" && <BackToWork />}
    </section>
  );
}

export function CaptureFlow({ vehicleId, taskId }: { vehicleId: string; taskId: string | null }) {
  const [activeKey, setActiveKey] = useState<CellKey | null>(null);
  const [attachedIds, setAttachedIds] = useState<string[] | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [openedAt] = useState(() => Date.now());

  const lifecycle = useDraftLifecycle(vehicleId, setActiveKey, setAttachedIds);
  const tenantInstant = useTenantInstant();
  const { draft, setDraft, draftLoaded, held, screen, setScreen } = lifecycle;
  const needsTask = useActor()?.scope !== "TENANT";
  const resumedDraft = lifecycle.resumedStartedAt !== null ? draft : null;
  const { gate, tasks, preferredTask, tasksError, reload, settle } = useTaskGate({
    vehicleId,
    linkTaskId: taskId,
    needsTask,
    resumedDraft,
  });
  const client = useQueryClient();
  const faults = useStorageFaults();
  const resumedStartedAt = lifecycle.resumedStartedAt ?? undefined;
  const motive = useCaptureContext(vehicleId, resumedStartedAt, draftLoaded);

  const rigComp = useRigComposition({
    motive: motive.data,
    vehicleId,
    draftLoaded,
    attachedIds,
    setAttachedIds,
    resumedStartedAt,
    holding: screen !== "start",
    draftStartedAt: draft?.startedAt,
    draftCombinationId: draft?.combinationId,
  });
  const {
    confirmedIds,
    contexts,
    heldMotive,
    membersError,
    membersRefreshing,
    refetchMembers,
    staleMembers,
    refetchStaleMembers,
    toggleAttached,
  } = rigComp;
  const shownMotive = heldMotive ?? motive.data;
  const working =
    (screen === "capture" || screen === "review") &&
    !held &&
    !lifecycle.otherDriverHeld &&
    (resumedDraft === null || gate.kind === "resume");
  useUnitSummary(working ? (contexts ?? null) : null, draft, setDraft);
  const motiveFailure = failureSoFar(motive);
  const reloadMotive = () => void askNow(client, captureContextKey(vehicleId, resumedStartedAt));
  const vehicleStale = motive.isError && motive.data !== undefined;
  const vehicleRefused =
    vehicleStale && captureAnswer(motive.error, "this vehicle").kind === "refused";

  const labels = useUnitLabels();
  const progress = deriveProgress(contexts, draft, openedAt, labels);
  const { doneCells, absent, units, doneCount, expectedPositions, severityOf, governingOf } =
    progress;
  const motiveCtx = contexts?.find((c) => c.vehicleId === vehicleId);
  useRecordTitle(motiveCtx ? `Inspection of ${motiveCtx.fleetNumber}` : null);
  const active = activeKey === null ? undefined : progress.byCell.get(activeKey);

  const { handleChange, handleDone, handleAbsent, unsavedOf } = useEntryHandlers({
    draft,
    setDraft,
    setActiveKey,
    rig: progress.rig,
    doneCells,
    absent,
    onEntry: lifecycle.dismissEnded,
    onEnded: lifecycle.leaveEnded,
  });

  const cited = needsTask
    ? citedTask({ preferredTask, tasks, unit: vehicleId, ticked: confirmedIds ?? [vehicleId] })
    : undefined;
  const untickedTaskUnit =
    needsTask && cited === undefined ? (preferredTask?.fleetNumber ?? "this vehicle") : null;

  function handleStart(init: {
    odometerKm: number | null;
    observedMemberVehicleIds: string[];
    warnings: RecordedWarning[];
  }) {
    const ctx = motive.data;
    if (!ctx) return;
    let startTaskId = taskId;
    if (needsTask) {
      if (cited === undefined) return;
      startTaskId = cited.id;
    }
    setAttachedIds(init.observedMemberVehicleIds);
    rigComp.hold();
    void lifecycle.startDraftAndAdvance(ctx, { ...init, taskId: startTaskId });
  }

  function handleText(patch: { comment: string | null } | { defectReport: string | null }) {
    if (submitting || !draft) return;
    setDraft((d) => (d ? { ...d, ...patch } : d));
    void saveHeader(draft.clientUuid, patch).catch((error: unknown) => {
      if (error instanceof InspectionEnded) lifecycle.leaveEnded();
      else writeFailed();
    });
  }

  function handleSubmit(patch: { comment: string | null; defectReport: string | null }) {
    if (submitting || !draft || !motiveCtx) return;
    setSubmitting(true);
    void (async () => {
      let queued: string | null = null;
      try {
        const entry = await submitDraft(
          { ...patch, clientUuid: draft.clientUuid, unsaved: unsavedOf(draft.clientUuid) },
          {
            submittedAt: new Date().toISOString(),
            granularityMm: motiveCtx.config.treadGranularityMm,
            deviceId: deviceId(),
            appVersion,
            rigCells: progress.rig.map((r) => r.key),
          },
        );
        inspectionEnded();
        queued = entry.clientUuid;
        await attemptSend(entry.clientUuid);
        void flushPhotos();
        setOutcome(await queueOutcome(entry.clientUuid));
        setDraft(null);
        setScreen("done");
      } catch (error) {
        if (queued !== null) {
          setOutcome(await outcomeAfterFault(queued));
          setDraft(null);
          setScreen("done");
          return;
        }
        setSubmitting(false);
        if (error instanceof InspectionEnded) lifecycle.leaveEnded();
        else writeFailed();
      }
    })();
  }

  let body: ReactNode;
  if (screen === "done" && outcome) {
    body = (
      <CaptureDone
        state={outcome.state}
        lastCode={outcome.lastCode}
        lastStatus={outcome.lastStatus}
        stampHeld={outcome.stampHeld}
        afterFault={outcome.afterFault}
      />
    );
  } else if (
    !draftLoaded ||
    (heldMotive === undefined && motive.isPending && motiveFailure === null)
  ) {
    body = <p className="cap-wait">Loading…</p>;
  } else if (lifecycle.otherDriverHeld) {
    body = (
      <section className="cap-screen">
        <p role="alert" className="cap-alert cap-alert--stop">
          Another driver has an inspection open on this phone. They need to sign in here and finish
          it before anyone else can start one.
        </p>
        <BackToWork />
      </section>
    );
  } else if (held) {
    const heldName = held.fleetNumber ?? "the other vehicle";
    body = (
      <section className="cap-screen">
        <p role="alert" className="cap-alert cap-alert--stop">
          An inspection for another vehicle is still open on this phone. Finish that one first.
        </p>
        <Button to={resumeCapturePath(held)} variant="primary" size="glove" block>
          Go to it
        </Button>
        <ConfirmDiscard
          trigger="Discard it"
          question={`Discard the inspection of ${heldName}?`}
          consequence={draftLostWords(held)}
          confirm="Discard"
          onConfirm={() => lifecycle.discardHeld(held.clientUuid)}
        />
      </section>
    );
  } else if (resumedDraft !== null && gate.kind === "loading") {
    body = <p className="cap-wait">Loading…</p>;
  } else if (resumedDraft !== null && gate.kind === "choose") {
    const task = gate.task;
    body = (
      <TaskChoice
        draft={resumedDraft}
        onCarryOn={() =>
          void lifecycle.carryOn(resumedDraft.clientUuid, task.id).then((ok) => {
            if (ok) settle();
          })
        }
        onStartAgain={() => lifecycle.discardCurrent(resumedDraft.clientUuid)}
      />
    );
  } else if (screen === "start" && draft === null && gate.kind === "loading") {
    body = <p className="cap-wait">Loading…</p>;
  } else if (
    screen === "start" &&
    draft === null &&
    (gate.kind === "nothing-due" || (gate.kind === "forward" && lifecycle.endedElsewhere))
  ) {
    body = (
      <section className="cap-screen">
        <p role="status" className="cap-alert cap-alert--caution">
          Nothing is due on this vehicle for you. An inspection starts from a task on My
          inspections.
        </p>
        <BackToWork />
      </section>
    );
  } else if (screen === "start" && draft === null && gate.kind === "forward") {
    body = <Navigate to={taskPath(gate.task)} replace />;
  } else if (screen === "start" && draft === null && gate.kind === "pick") {
    body = <TaskPick tasks={gate.tasks} />;
  } else if (screen === "start" && draft === null && gate.kind === "tasks-failed") {
    body = (
      <LoadFailure
        error={tasksError}
        refused="this vehicle"
        loading="your inspections"
        saved={false}
        reloadLabel="Reload"
        onReload={reload}
        wayBack
      />
    );
  } else if (!shownMotive || (screen === "start" && vehicleRefused)) {
    body = (
      <LoadFailure
        error={motiveFailure}
        refused="this vehicle"
        loading="this vehicle"
        saved={false}
        reloadLabel="Reload vehicle"
        onReload={reloadMotive}
      />
    );
  } else if (screen === "start") {
    const failedAt = [
      ...(vehicleStale ? [motive.dataUpdatedAt] : []),
      ...staleMembers.map((m) => m.copyAt),
    ];
    body = (
      <>
        {failedAt.length > 0 && (
          <RefreshNotice
            error={vehicleStale ? motive.error : memberErrorReloadWontClear(staleMembers)}
            refused={vehicleStale ? "this vehicle" : "a unit on this rig"}
            subject={vehicleStale ? "this vehicle" : "the rest of the rig"}
            copyAt={Math.min(...failedAt)}
            reloadLabel={vehicleStale ? "Reload vehicle" : "Reload rig"}
            onReload={() => {
              if (vehicleStale) reloadMotive();
              refetchStaleMembers();
            }}
          />
        )}
        <CaptureStart
          motive={shownMotive}
          storageBlocked={faults.cannotStart}
          readingAgain={(motive.isStale && motive.isFetching) || membersRefreshing}
          untickedTaskUnit={untickedTaskUnit}
          attachedIds={confirmedIds ?? [vehicleId]}
          onToggleAttached={toggleAttached}
          onStart={handleStart}
        />
      </>
    );
  } else if (membersError !== null) {
    body = (
      <LoadFailure
        error={membersError}
        refused="a unit on this rig"
        loading="the rest of the rig"
        saved
        reloadLabel="Reload rig"
        onReload={refetchMembers}
      />
    );
  } else if (!contexts || !draft) {
    body = <p className="cap-wait">Loading…</p>;
  } else if (screen === "review") {
    body = (
      <CaptureReview
        contexts={contexts}
        draft={draft}
        doneCells={doneCells}
        absentCells={absent}
        resumedStartedAt={lifecycle.resumedStartedAt}
        onBack={() => setScreen("capture")}
        onOpen={(cell) => {
          setScreen("capture");
          setActiveKey(cell);
        }}
        onText={handleText}
        onSubmit={handleSubmit}
        submitting={submitting}
      />
    );
  } else {
    body = (
      <section className="cap-screen" aria-labelledby="capture-heading">
        <header className="cap-screen-head">
          <p className="cap-eyebrow">{motiveCtx?.fleetNumber}</p>
          {lifecycle.resumedStartedAt !== null && (
            <p className="cap-screen-sub">Started {tenantInstant(lifecycle.resumedStartedAt)}</p>
          )}
          <h1 id="capture-heading" className="cap-screen-title">
            {doneCount} of {expectedPositions} done
          </h1>
          {units.length > 1 && (
            <ul className="cap-tally">
              {units.map((u) => (
                <li key={u.vehicleId} className="cap-tally-row">
                  <span className="cap-tally-id">{u.fleetNumber}</span>
                  <span className="cap-tally-count">
                    {u.done}/{u.total}
                  </span>
                  <span className="cap-tally-note">
                    {u.done === u.total ? "all done" : `${u.total - u.done} left`}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </header>

        <CaptureDiagram
          positions={progress.rig}
          severityOf={severityOf}
          governingOf={governingOf}
          onOpen={setActiveKey}
          activeKey={activeKey}
          absentCells={absent}
        />

        <Button variant="primary" size="glove" block onClick={() => setScreen("review")}>
          Review and submit ›
        </Button>

        <ConfirmDiscard
          trigger="Discard this inspection"
          question={`Discard the inspection of ${motiveCtx?.fleetNumber ?? draft.fleetNumber ?? "this vehicle"}?`}
          consequence={lostWords(doneCount, absent.size)}
          confirm="Discard"
          onConfirm={() => lifecycle.discardCurrent(draft.clientUuid)}
        />

        {active && (
          <div className="cap-sheet-layer" ref={inertOutside}>
            <PositionSheet
              key={active.key}
              rig={active}
              ctx={active.unit}
              savedEntry={draft.positions[active.key]}
              onChange={handleChange}
              onDone={handleDone}
              onClose={() => setActiveKey(null)}
              absent={absent.has(active.key)}
              onAbsent={handleAbsent}
              inspection={draft.clientUuid}
              onEnded={lifecycle.leaveEnded}
            />
          </div>
        )}
      </section>
    );
  }

  return (
    <>
      {(faults.cannotStart || faults.unsavedWrite) && (
        <div className="cap-alert cap-alert--stop cap-banner">
          <p role="alert" className="cap-banner-msg">
            {faults.cannotStart
              ? "This phone is not letting the app save anything, so an inspection cannot be started. Private browsing or a work-phone setting usually causes this."
              : "This phone is not saving reliably. Keep the app open until this inspection has been sent."}
          </p>
          {faults.cannotStart && (
            <Button variant="secondary" size="glove" onClick={lifecycle.retryStorage}>
              Recheck storage
            </Button>
          )}
        </div>
      )}
      {lifecycle.endedElsewhere && screen !== "done" && (
        <p role="alert" className="cap-alert cap-alert--caution">
          The inspection you had open here was sent or discarded in another window. Anything you
          entered after that was not kept.
        </p>
      )}
      {lifecycle.signInNeeded && (
        <div className="cap-alert cap-alert--stop cap-banner cap-signin">
          <p role="alert" className="cap-banner-msg">
            Sign in before you start an inspection.
          </p>
          {bearerMode() && <SignInButton label="Sign in" />}
        </div>
      )}
      {body}
    </>
  );
}
