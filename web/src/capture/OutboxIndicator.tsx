import { useEffect, useState } from "react";

import { stampSubject } from "../api/token";
import { SignInButton } from "../auth/SignInButton";
import { Button } from "../ui/Button";

import { ConfirmDiscard } from "./ConfirmDiscard";
import type { OutboxEntry } from "./outbox";
import {
  CLOCK_AHEAD_COPY,
  discardEntry,
  flushOutbox,
  heldBy,
  isStale,
  NOT_ON_TASK_COPY,
  STAMP_HOLD_COPY,
  startOutboxHeartbeat,
} from "./outbox";
import { discardPhoto } from "./photoQueue";
import { mayCarry } from "./sendRules";
import { holdsForSignIn, UNREADABLE, useOutbox, usePhotoQueue, useSignInToSend } from "./useOutbox";
import "./outbox.css";

const UNREADABLE_COPY = "This phone's saved inspections cannot be read.";

export function OutboxIndicator() {
  const queue = useOutbox();
  const photoQueue = usePhotoQueue();
  const unreadable = queue === UNREADABLE || photoQueue === UNREADABLE;
  const entries = queue === UNREADABLE ? [] : queue;
  const photos = photoQueue === UNREADABLE ? { waiting: 0, failed: [] } : photoQueue;
  const needSignIn = useSignInToSend(queue, photoQueue);
  const signInFor = [
    ...(needSignIn.inspections > 0
      ? [`${needSignIn.inspections}\u00a0inspection${needSignIn.inspections === 1 ? "" : "s"}`]
      : []),
    ...(needSignIn.photos > 0
      ? [`${needSignIn.photos}\u00a0photo${needSignIn.photos === 1 ? "" : "s"}`]
      : []),
  ];
  const [removeFailed, setRemoveFailed] = useState<string | null>(null);

  function remove(clientUuid: string) {
    setRemoveFailed(null);
    discardEntry(clientUuid).catch(() => setRemoveFailed(clientUuid));
  }

  function removePhoto(clientUuid: string) {
    setRemoveFailed(null);
    discardPhoto(clientUuid).catch(() => setRemoveFailed(clientUuid));
  }

  useEffect(() => {
    void flushOutbox();
    const onOnline = () => void flushOutbox();
    window.addEventListener("online", onOnline);
    const stopHeartbeat = startOutboxHeartbeat();
    return () => {
      window.removeEventListener("online", onOnline);
      stopHeartbeat();
    };
  }, []);

  if (!unreadable && entries.length === 0 && photos.waiting === 0 && photos.failed.length === 0) {
    return null;
  }
  const waiting = entries.filter((e) => e.state !== "failed");
  const blocked = entries.filter((e) => e.state === "failed");
  const stale = waiting.filter((e) => isStale(e));
  const me = stampSubject();
  const onClock = (e: OutboxEntry) => e.lastCode === "TY021" && mayCarry(e, me);
  const signsIn = (e: OutboxEntry) => needSignIn.inspections > 0 && holdsForSignIn(e, me);
  const causeOf = (e: OutboxEntry) =>
    mayCarry(e, me) ? heldBy(e.lastStatus, e.lastCode) : STAMP_HOLD_COPY;
  const staleClock = stale.some(onClock);
  const staleSignIn = stale.some(signsIn);
  const others = stale.filter((e) => !onClock(e) && !signsIn(e));
  const staleOnSignal = others.some((e) => causeOf(e) === null);
  const staleCauses = [
    ...new Set(others.map(causeOf).filter((cause): cause is string => cause !== null)),
  ];

  return (
    <section className="cap-outbox" aria-label="Saved on this phone">
      <div className="cap-outbox-body">
        <div className="cap-outbox-lines" role="status">
          {unreadable && (
            <span className="cap-outbox-line cap-outbox-line--stop" role="alert">
              {UNREADABLE_COPY}
            </span>
          )}
          {waiting.length > 0 && (
            <span className="cap-outbox-line">
              {waiting.length} inspection{waiting.length === 1 ? "" : "s"} waiting to send
            </span>
          )}
          {photos.waiting > 0 && (
            <span className="cap-outbox-line">
              {photos.waiting} photo{photos.waiting === 1 ? "" : "s"} waiting to send
            </span>
          )}
          {blocked.length > 0 && (
            <span className="cap-outbox-line cap-outbox-line--stop" role="alert">
              {blocked.length} inspection{blocked.length === 1 ? " needs" : "s need"} the office
            </span>
          )}
          {photos.failed.length > 0 && (
            <span className="cap-outbox-line cap-outbox-line--stop" role="alert">
              {photos.failed.length} photo{photos.failed.length === 1 ? "" : "s"} could not be sent
            </span>
          )}
          {waiting.some(onClock) && (
            <span className="cap-outbox-line cap-outbox-line--stop" role="alert">
              {staleClock && "Waiting over two days. "}
              {CLOCK_AHEAD_COPY}
            </span>
          )}
          {signInFor.length > 0 && (
            <span
              className={staleSignIn ? "cap-outbox-line cap-outbox-line--stop" : "cap-outbox-line"}
              role={staleSignIn ? "alert" : undefined}
            >
              {staleSignIn && "Waiting over two days. "}
              Sign in to send {signInFor.join(" and ")}
            </span>
          )}
          {staleOnSignal && (
            <span className="cap-outbox-line cap-outbox-line--stop" role="alert">
              Waiting over two days. Please find signal and sync.
            </span>
          )}
          {staleCauses.map((cause) => (
            <span key={cause} className="cap-outbox-line cap-outbox-line--stop" role="alert">
              Waiting over two days. {cause}
            </span>
          ))}
        </div>
        {blocked.map((e) => (
          <div key={e.clientUuid} className="cap-outbox-line cap-outbox-line--stop">
            <ConfirmDiscard
              trigger={
                e.fleetNumber ? `The office has ${e.fleetNumber}` : "The office has this one"
              }
              question="Remove this inspection from the phone?"
              consequence="The office must already have these readings; nothing will be sent."
              confirm="Remove"
              onConfirm={() => remove(e.clientUuid)}
            />
            {e.lastCode === "TY029" && <span>{NOT_ON_TASK_COPY}</span>}
            {removeFailed === e.clientUuid && (
              <span role="alert">Could not remove it. Try again.</span>
            )}
          </div>
        ))}
        {photos.failed.map((p) => (
          <div key={p.clientUuid} className="cap-outbox-line cap-outbox-line--stop">
            <ConfirmDiscard
              trigger={p.fleetNumber ? `Remove the photo of ${p.fleetNumber}` : "Remove this photo"}
              question="Remove this photo from the phone?"
              consequence="It will not be sent to the office."
              confirm="Remove"
              onConfirm={() => removePhoto(p.clientUuid)}
            />
            {removeFailed === p.clientUuid && (
              <span role="alert">Could not remove it. Try again.</span>
            )}
          </div>
        ))}
      </div>
      {signInFor.length > 0 && <SignInButton label="Sign in" />}
      <Button
        variant="secondary"
        size="glove"
        className="cap-outbox-sync"
        onClick={() => void flushOutbox({ force: true })}
      >
        Sync now
      </Button>
    </section>
  );
}
