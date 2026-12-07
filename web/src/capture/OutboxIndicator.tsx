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
import { holdsForSignIn, useOutbox, usePhotoQueue, useSignInToSend } from "./useOutbox";
import "./outbox.css";

// Mounted in the app shell rather than inside capture: a driver who has walked
// away from the vehicle still needs to know something is waiting to send.
export function OutboxIndicator() {
  const entries = useOutbox();
  const photos = usePhotoQueue();
  const needSignIn = useSignInToSend(entries, photos);
  const signInFor = [
    ...(needSignIn.inspections > 0
      ? [`${needSignIn.inspections}\u00a0inspection${needSignIn.inspections === 1 ? "" : "s"}`]
      : []),
    ...(needSignIn.photos > 0
      ? [`${needSignIn.photos}\u00a0photo${needSignIn.photos === 1 ? "" : "s"}`]
      : []),
  ];
  // TYRE-218: the entry whose removal IndexedDB refused. It stays in the
  // queue, so without a line the tap reads as ignored (NFR-USE-005).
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
    // FR-OFF-009: on app-open, and whenever connectivity returns while the
    // app is open. Never Background Sync. iOS Safari has none and ADR-0009
    // settled that nothing here depends on it.
    void flushOutbox();
    const onOnline = () => void flushOutbox();
    window.addEventListener("online", onOnline);
    // FR-OFF-012's schedule needs a pulse while the app is open.
    const stopHeartbeat = startOutboxHeartbeat();
    return () => {
      window.removeEventListener("online", onOnline);
      stopHeartbeat();
    };
  }, []);

  // U270: a photograph alone keeps the band, since it holds sign-out and its
  // Remove must be reachable (TYRE-152, Lead's call 17).
  if (entries.length === 0 && photos.waiting === 0 && photos.failed.length === 0) return null;
  // FR-OFF-013: a permanent refusal is not 'waiting to send'. Nothing is
  // going to happen to it without a person, and saying otherwise leaves a
  // driver watching a queue that will never drain.
  const waiting = entries.filter((e) => e.state !== "failed");
  const blocked = entries.filter((e) => e.state === "failed");
  const stale = waiting.filter((e) => isStale(e));
  // FR-OFF-020 warns of a stale entry once, naming what it waits on. The
  // clock line and the band's sign-in line prefix the warning for the entries
  // they cover. Any other stale entry gets a line per cause.
  const me = stampSubject();
  // U104: sendEntry sends nothing mayCarry refuses, so an entry `me` may not
  // carry waits on its stamped driver's sign-in, whatever hold it last met.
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
    <div className="cap-outbox">
      {/* Only the lines are live, so the actions beside them, and the sign-in
          action's own alert, are not read into every status change. */}
      <div className="cap-outbox-lines" role="status">
        {/* NFR-USE-009: the count is in words, not only a coloured badge. */}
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
        {blocked.map((e) => (
          // ConfirmDiscard renders block content (section/p) once opened, which a
          // <span>, phrasing content only, cannot legally contain.
          <div key={e.clientUuid} className="cap-outbox-line cap-outbox-line--stop">
            {/* TYRE-167/FR-OFF-013: the recovery action once the office has
                taken the readings by phone, confirmed, never automatic.
                Named by vehicle so two failed entries get two
                distinguishable delete buttons. */}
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
        {photos.failed.length > 0 && (
          <span className="cap-outbox-line cap-outbox-line--stop" role="alert">
            {photos.failed.length} photo{photos.failed.length === 1 ? "" : "s"} could not be sent
          </span>
        )}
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
      {signInFor.length > 0 && <SignInButton label="Sign in" />}
      {/* FR-OFF-010 */}
      <Button
        variant="secondary"
        size="glove"
        className="cap-outbox-sync"
        onClick={() => void flushOutbox({ force: true })}
      >
        Sync now
      </Button>
    </div>
  );
}
