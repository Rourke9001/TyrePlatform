import { useEffect, useRef, useState } from "react";

import { stampSubject } from "../api/token";
import { ConfirmDiscard } from "./ConfirmDiscard";
import type { Draft } from "./draft";
import { InspectionEnded, loadDraft } from "./draft";
import { draftLostWords } from "./lostWords";
import { discardDraft } from "./photoQueue";
import { mayCarry } from "./sendRules";
import { inspectionEnded, writeFailed } from "./storageFaults";

export function ErrorDiscard({ onDiscarded }: { onDiscarded: () => void }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [failed, setFailed] = useState(false);
  const dropped = useRef(false);

  useEffect(() => {
    dropped.current = false;
    void loadDraft().then(
      (existing) => {
        if (dropped.current) return;
        if (existing && mayCarry(existing, stampSubject())) setDraft(existing);
      },
      () => undefined,
    );
    return () => {
      dropped.current = true;
    };
  }, []);

  if (draft === null) return null;

  function discard(clientUuid: string) {
    void discardDraft(clientUuid)
      .catch((error: unknown) => {
        if (!(error instanceof InspectionEnded)) throw error;
      })
      .then(
        () => {
          inspectionEnded();
          if (!dropped.current) onDiscarded();
        },
        () => {
          writeFailed();
          if (!dropped.current) setFailed(true);
        },
      );
  }

  return (
    <>
      <ConfirmDiscard
        trigger="Discard this inspection"
        question={
          draft.fleetNumber === null
            ? "Discard this inspection?"
            : `Discard the inspection of ${draft.fleetNumber}?`
        }
        consequence={draftLostWords(draft)}
        confirm="Discard"
        onConfirm={() => discard(draft.clientUuid)}
      />
      {failed && <p role="alert">Could not discard it. This phone is not saving reliably.</p>}
    </>
  );
}
