import type { ReactNode } from "react";
import { useState } from "react";
import { Navigate } from "react-router";

import { ApiError } from "../api/apiError";
import { bearerMode, stampSubject } from "../api/token";
import { ACCESS_COPY, failureOf, useActor } from "../auth/actorContext";
import { SignInButton } from "../auth/SignInButton";
import { Button } from "../ui/Button";
import { inertOutside } from "../ui/inertOutside";

import { CaptureDiagram } from "./CaptureDiagram";
import { BackToWork, CaptureDone } from "./CaptureDone";
import { CaptureReview } from "./CaptureReview";
import { CaptureStart } from "./CaptureStart";
import { ConfirmDiscard } from "./ConfirmDiscard";
import type { RecordedWarning } from "./draft";
import { draftPath, InspectionEnded, saveHeader } from "./draft";
import { useCaptureContext } from "./captureContext";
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
  lastCode: string | null;
  lastStatus: number | null;
  stampHeld: boolean;
  // The send or the queue read failed after the queue write resolved, so the
  // entry is held and nothing is known of its state (TYRE-487 F4).
  afterFault?: boolean;
}

// The queue, not the response, decides what the driver is told: a dead
// network and a refusal reach here the same way and mean opposite things
// (FR-OFF-012 vs FR-OFF-013).
async function queueOutcome(clientUuid: string): Promise<Outcome> {
  const still = (await listOutbox()).find((e) => e.clientUuid === clientUuid);
  return still === undefined
    ? { state: "sent", lastCode: null, lastStatus: null, stampHeld: false }
    : {
        state: still.state === "failed" ? "failed" : "queued",
        lastCode: still.lastCode ?? null,
        lastStatus: still.lastStatus,
        stampHeld: !mayCarry(still, stampSubject()),
      };
}

// A fault after the queue write. A send that has landed, been refused or is
// held for a reason signal cannot clear is said as such once the queue reads;
// only an entry that is waiting, or a second read that fails, gets the
// owner's "will send" words (U285, U312, TYRE-487 R2).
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

// NFR-USE-005: a 403 answers the same on every reload, so it says who can
// change it (TYRE-329). On this read a 403 "forbidden" is a vehicle outside
// the driver's capture set (ADR-0006), not the unset account failureOf
// takes it for on GET /api/me.
function refusalWords(error: unknown, what: string): string | null {
  if (!(error instanceof ApiError) || error.status !== 403) return null;
  if (error.code === "tenant_inactive") return ACCESS_COPY["tenant-inactive"].body;
  if (error.code === "not_provisioned") return ACCESS_COPY["not-set-up"].body;
  return `You do not have permission to inspect ${what}. Ask your fleet office to check you are assigned to it.`;
}

type Answer = { kind: "refused" | "unavailable"; said: string } | { kind: "signed-out" | "signal" };

// The four answers a capture read can get, for the motive and for the rig's
// members alike: a refusal says who can change it; a signed-out driver signs
// in; the token store's latch clears only on a page reload (apiError.ts); the
// rest is signal. LoadFailure and RefreshNotice both read it, so the two
// presentations cannot drift (TYRE-334). TYRE-465 makes this one table for
// every capture screen.
function answerOf(error: unknown, refused: string): Answer {
  const refusal = refusalWords(error, refused);
  if (refusal !== null) return { kind: "refused", said: refusal };
  const failure = failureOf(error);
  if (failure === "unavailable") {
    return { kind: "unavailable", said: ACCESS_COPY.unavailable.body };
  }
  return { kind: failure === "signed-out" ? "signed-out" : "signal" };
}

// The notice takes the member answer "Reload rig" cannot clear, wherever it
// sits in the walk: a refusal (spec section 1, case 3), then the token store's
// latch, which only a page reload clears (apiError.ts).
function memberNoticeError(stale: readonly { error: unknown }[]): unknown {
  const first = (kind: Answer["kind"]) =>
    stale.find((m) => answerOf(m.error, "a unit on this rig").kind === kind);
  return (first("refused") ?? first("unavailable") ?? stale[0])?.error;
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
  if (answer.kind === "refused") return <BackToWork />;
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

// U179, TYRE-334: a refresh failed and the copy stands. A status, not an
// alert, and it moves no focus: the driver can still start.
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
  const answer = answerOf(error, refused);
  const shows = `Showing the copy from ${tenantDate(new Date(copyAt))}.`;
  let sentence: string;
  if (answer.kind === "refused" || answer.kind === "unavailable") {
    sentence = `${answer.said} ${shows}`;
  } else if (answer.kind === "signed-out") {
    sentence = `Sign in to refresh ${subject}. ${shows}`;
  } else {
    sentence = `Could not refresh ${subject}. ${shows} Find signal, then reload.`;
  }
  return (
    <div role="status" className="cap-alert cap-alert--caution cap-refresh">
      <p className="cap-refresh-msg">{sentence}</p>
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
  // Adds "My inspections" where the controls do not carry it already.
  wayBack?: boolean;
}) {
  const answer = answerOf(error, refused);
  const reason =
    answer.kind === "refused" || answer.kind === "unavailable"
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
  // A cell, not a position id: two member units of the same axle
  // configuration share every position id, so an id alone opens the wrong
  // unit's sheet on a rig (draft.cellKey). Owned here, not by any one
  // hook below, since the draft's resume and the entry handlers both
  // write it.
  const [activeKey, setActiveKey] = useState<string | null>(null);
  // FR-INS-062: which member units are confirmed attached. Owned here, not
  // by useRigComposition, since the draft's resume and discard also write
  // it.
  const [attachedIds, setAttachedIds] = useState<string[] | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // Frozen at mount: severityOf runs once per cell per render, and a
  // wear-rate comparison must not move with a re-render.
  const [openedAt] = useState(() => Date.now());

  const lifecycle = useDraftLifecycle(vehicleId, setActiveKey, setAttachedIds);
  const tenantInstant = useTenantInstant();
  const { draft, setDraft, resumed, held, screen, setScreen } = lifecycle;
  // "A driver" in the ticket is an actor whose scope is not tenant-wide
  // (ADR-0011, U87). No actor yet counts as scoped, so the gate fails closed.
  const scoped = useActor()?.scope !== "TENANT";
  const resumedDraft = lifecycle.resumedStartedAt !== null ? draft : null;
  const { gate, tasks, linkTask, tasksError, reload, settle } = useTaskGate({
    vehicleId,
    linkTaskId: taskId,
    scoped,
    resumedDraft,
  });
  const faults = useStorageFaults();
  // Read once the draft has loaded, so a resumed draft's units are keyed on
  // its own window and never asked of the server first at now (U148); the
  // seed in captureContext.ts says what that key serves.
  const startedAt = lifecycle.resumedStartedAt ?? undefined;
  const motive = useCaptureContext(vehicleId, startedAt, resumed);

  // U186: past the start screen, the walk-around and the review read held contexts.
  const rigComp = useRigComposition(
    motive.data,
    vehicleId,
    resumed,
    attachedIds,
    setAttachedIds,
    startedAt,
    screen !== "start",
    draft?.startedAt,
    draft?.combinationId,
  );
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
  // Only the draft being worked on this vehicle takes the summary: never one
  // held for another vehicle or driver, nor one whose task choice is still
  // open, since that screen writes nothing (TYRE-323 B7).
  const working =
    (screen === "capture" || screen === "review") &&
    !held &&
    !lifecycle.otherDriverHeld &&
    (resumedDraft === null || gate.kind === "resume");
  useUnitSummary(working ? (contexts ?? null) : null, draft, setDraft);
  // A failure is read only with no data, so a copy outlives a failed refresh
  // (U179); the start screen says so in a notice (TYRE-334).
  const vehicleStale = motive.isError && motive.data !== undefined;

  // The tenant's unit words, read once for every position's warnings.
  const labels = useUnitLabels();
  const progress = deriveProgress(contexts, draft, openedAt, labels);
  const { doneCells, absent, units, doneCount, totalPositions, severityOf, governingOf } = progress;
  const motiveCtx = contexts?.find((c) => c.vehicleId === vehicleId);
  // TYRE-457: the title says the vehicle in the discard question's words.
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

  const cited = scoped
    ? citedTask({ linkTask, tasks, unit: vehicleId, ticked: confirmedIds ?? [vehicleId] })
    : undefined;
  const startBlockedFor =
    scoped && cited === undefined ? (linkTask?.fleetNumber ?? "this vehicle") : null;

  function handleStart(init: {
    odometerKm: number | null;
    observedMemberVehicleIds: string[];
    warnings: RecordedWarning[];
  }) {
    const ctx = motive.data;
    if (!ctx) return;
    // The task goes into the draft at Start, from the units ticked then (the
    // owner's answer 3). A tenant-wide actor's draft carries the link's task.
    let startTaskId = taskId;
    if (scoped) {
      if (cited === undefined) return;
      startTaskId = cited.id;
    }
    setAttachedIds(init.observedMemberVehicleIds);
    rigComp.hold();
    void lifecycle.startDraftAndAdvance(ctx, { ...init, taskId: startTaskId });
  }

  // The review's two boxes live in the draft as they are typed, so opening a
  // tyre or going back to the vehicle unmounts the review and loses neither
  // (FR-OFF-005). Once Submit is tapped the queue write takes the draft, so a
  // later word has no draft to reach (TYRE-448).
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
            // The configured granularity, stamped on every reading (FR-INS-021).
            // The payload carries one value for the whole inspection (payload.ts).
            granularityMm: motiveCtx.config.treadGranularityMm,
            deviceId: deviceId(),
            appVersion,
            totalPositions,
          },
        );
        // Queued: the inspection is off the draft, so a warning about its
        // writes has nothing left to warn of (TYRE-339).
        inspectionEnded();
        queued = entry.clientUuid;
        await attemptSend(entry.clientUuid);
        // attemptSend is not flushOutbox, so the photographs it released
        // are sent from here, unawaited: Done never waits on an upload
        // (TYRE-152, FR-OFF-018).
        void flushPhotos();
        setOutcome(await queueOutcome(entry.clientUuid));
        setDraft(null);
        setScreen("done");
      } catch (error) {
        if (queued !== null) {
          // The entry is held, so Review has nothing to retry and no write
          // failed: degraded stays unset (capture-error-recovery spec
          // section 3, TYRE-487 F4).
          setOutcome(await outcomeAfterFault(queued));
          setDraft(null);
          setScreen("done");
          return;
        }
        setSubmitting(false);
        if (error instanceof InspectionEnded) lifecycle.leaveEnded();
        // An inspection is in hand and still on screen, so this is recoverable
        // in a way the pre-start case is not.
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
    !resumed ||
    // A held motive does not wait on its query (U186).
    (heldMotive === undefined && motive.isPending) ||
    // Only the start screen waits on a stale copy that is fetching (U179, U186).
    (screen === "start" &&
      ((motive.data !== undefined && motive.isStale && motive.isFetching) || membersRefreshing))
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
        {/* A plain anchor for BackToWork's reason (CaptureDone.tsx). */}
        <a className="cap-primary" href={draftPath(held)}>
          Go to it
        </a>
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
    // A failed write leaves the choice up under the storage banner.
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
  } else if (screen === "start" && draft === null && gate.kind === "nothing-due") {
    // U143: a driver inspects only when a task asks for it.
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
    // A coupled trailer is captured through its motive, so its address sends
    // the driver there. Replace, so Back does not return to an address that
    // only sends them on (TYRE-491).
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
  } else if (!shownMotive) {
    // NFR-AVL-002: starting requires the server; every threshold and
    // warning depends on data that must have arrived. The storage-unavailable
    // alert is hoisted so its retry can sit beside this screen's own, each
    // naming its own action.
    body = (
      <LoadFailure
        error={motive.error}
        refused="this vehicle"
        loading="this vehicle"
        saved={false}
        reloadLabel="Reload vehicle"
        onReload={() => void motive.refetch()}
      />
    );
  } else if (
    screen === "start" &&
    vehicleStale &&
    answerOf(motive.error, "this vehicle").kind === "refused"
  ) {
    // The owner's answer of 19 Nov 2026: a refused vehicle stops the start
    // screen as a first load does. The copy stays cached, and a later success
    // restores Start.
    body = (
      <LoadFailure
        error={motive.error}
        refused="this vehicle"
        loading="this vehicle"
        saved={false}
        reloadLabel="Reload vehicle"
        onReload={() => void motive.refetch()}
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
            error={vehicleStale ? motive.error : memberNoticeError(staleMembers)}
            refused={vehicleStale ? "this vehicle" : "a unit on this rig"}
            subject={vehicleStale ? "this vehicle" : "the rest of the rig"}
            copyAt={Math.min(...failedAt)}
            reloadLabel={vehicleStale ? "Reload vehicle" : "Reload rig"}
            onReload={() => {
              if (vehicleStale) void motive.refetch();
              refetchStaleMembers();
            }}
          />
        )}
        <CaptureStart
          motive={shownMotive}
          storageBlocked={faults.unavailable}
          startBlockedFor={startBlockedFor}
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
      <section className="cap-screen cap-capture" aria-labelledby="capture-heading">
        <header className="cap-screen-head">
          <p className="cap-eyebrow">{motiveCtx?.fleetNumber}</p>
          {/* The owner's answer 2 (TYRE-323): a resumed inspection says when
            it began, in the fleet's time (rule 6). One a Start began in this
            visit does not. */}
          {lifecycle.resumedStartedAt !== null && (
            <p className="cap-screen-sub">Started {tenantInstant(lifecycle.resumedStartedAt)}</p>
          )}
          {/* FR-INS-065: progress belongs above the diagram, not only at review.
            A driver mid-walk-around needs to know which unit is short while
            they are still standing next to it. */}
          <h1 id="capture-heading" className="cap-screen-title">
            {doneCount} of {totalPositions} done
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

        {/* Below the primary action and secondary in weight: a recovery path,
            never on the clean one (0 taps; 2 to discard). */}
        <ConfirmDiscard
          trigger="Discard this inspection"
          question={`Discard the inspection of ${motiveCtx?.fleetNumber ?? draft.fleetNumber ?? "this vehicle"}?`}
          consequence={lostWords(doneCount, absent.size)}
          confirm="Discard"
          onConfirm={() => lifecycle.discardCurrent(draft.clientUuid)}
        />

        {/* Laid over the diagram rather than replacing it: the active cell is
          the driver's place-keeper across 27 positions, and remounting the
          picture on every position is both slower and a new screen to
          re-read. Keyed on the position so reopening one gets a fresh sheet
          seeded from the draft rather than the previous position's state.
          The layer hides the rig and the shell, so they take no focus while
          it is open (WCAG 2.4.11, ui/inertOutside.ts). */}
        {active && (
          <div className="cap-sheet-layer" ref={inertOutside}>
            <PositionSheet
              key={active.key}
              rig={active}
              ctx={active.context}
              initial={draft.positions[active.key]}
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

  // Above every branch, not inside one: the driver can be on any screen when
  // a fault fires. One banner shows at a time and "unavailable" takes it
  // (TYRE-339); "degraded" stays non-blocking, since the readings are still
  // on screen and submittable.
  return (
    <>
      {(faults.unavailable || faults.degraded) && (
        <div role="alert" className="cap-alert cap-alert--stop cap-storage">
          <p className="cap-storage-msg">
            {faults.unavailable
              ? "This phone is not letting the app save anything, so an inspection cannot be started. Private browsing or a work-phone setting usually causes this."
              : "This phone is not saving reliably. Keep the app open until this inspection has been sent."}
          </p>
          {faults.unavailable && (
            // Named for what it retries. See the load-failure branch above
            // for why both retries need distinct labels.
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
        <div className="cap-alert cap-alert--stop cap-signin">
          <p role="alert" className="cap-signin-msg">
            Sign in before you start an inspection.
          </p>
          {bearerMode() && <SignInButton label="Sign in" />}
        </div>
      )}
      {body}
    </>
  );
}
