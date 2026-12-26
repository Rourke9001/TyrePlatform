import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { bearerMode, lastKnownSubject, stampSubject } from "../api/token";
import { resumeCapturePath } from "../capture/draft";
import { heldWorkOrNone, type HeldDraft, type HeldWork } from "../capture/outbox";
import { mayCarry } from "../capture/sendRules";
import { Button } from "../ui/Button";
import { signOut } from "./oidc";
import "./auth.css";

const UNFINISHED = "Sign-out did not finish. Try again.";

function photosHeld(photos: number): string {
  return photos === 1
    ? "You can't sign out yet. 1 photo is still on this phone. Sign out once it has sent, or remove it if it could not be sent."
    : `You can't sign out yet. ${photos} photos are still on this phone. Sign out once they have sent, or remove any that could not be sent.`;
}

function stillHeld(work: HeldWork, whose: Whose): string {
  const { draft, entries, photos } = work;
  if (draft === null && entries === 0) return photosHeld(photos);
  const also =
    photos === 0
      ? ""
      : photos === 1
        ? " 1 photo is on this phone too."
        : ` ${photos} photos are on this phone too.`;
  return inspectionsHeld(work, whose) + also;
}

function inspectionsHeld({ draft, entries }: HeldWork, whose: Whose): string {
  const open = "You can't sign out yet. An inspection is still open on this phone.";
  if (whose === "nobody") {
    const named = `${open} No driver is named on it, so no one can finish or send it.`;
    if (entries === 0) return named;
    return entries === 1
      ? `${named} 1 more inspection is on this phone too.`
      : `${named} ${entries} more inspections are on this phone too.`;
  }
  const finish =
    whose === "other" ? "It belongs to another driver; they sign in to finish it." : "Finish it.";
  if (entries === 0)
    return whose === "other" ? `${open} ${finish}` : `${open} Finish it, then sign out.`;
  if (draft !== null) {
    return entries === 1
      ? `${open} ${finish} 1 more inspection is on this phone too. Sign out once they have all sent, or remove any the office refused.`
      : `${open} ${finish} ${entries} more inspections are on this phone too. Sign out once they have all sent, or remove any the office refused.`;
  }
  return entries === 1
    ? "You can't sign out yet. 1 inspection is still on this phone. Sign out once it has sent, or remove it if the office refused it."
    : `You can't sign out yet. ${entries} inspections are still on this phone. Sign out once they have sent, or remove any the office refused.`;
}

type Whose = "mine" | "other" | "nobody";

function whoseDraft(draft: HeldDraft | null, subject: string | null): Whose {
  if (draft === null) return "mine";
  if (draft.driverSubject === null && !draft.legacy) return "nobody";
  return mayCarry(draft, subject) ? "mine" : "other";
}

export function SignOutButton({ size = "md" }: { size?: "md" | "glove" }) {
  const queryClient = useQueryClient();
  const [held, setHeld] = useState<HeldWork | null>(null);
  const [phase, setPhase] = useState<"idle" | "checking" | "signing-out">("idle");
  const [unfinished, setUnfinished] = useState(false);
  const inUse = phase !== "idle" || unfinished;
  if (!bearerMode() || (lastKnownSubject() === null && !inUse)) return null;

  async function onClick() {
    setPhase("checking");
    setHeld(null);
    setUnfinished(false);
    try {
      const work = await heldWorkOrNone();
      if (work.draft !== null || work.entries > 0 || work.photos > 0) {
        setHeld(work);
        return;
      }
      setPhase("signing-out");
      await signOut();
      void queryClient.resetQueries();
    } catch {
      setUnfinished(true);
    } finally {
      setPhase("idle");
    }
  }

  return (
    <div className="auth-signout">
      <Button
        variant="secondary"
        size={size}
        loading={phase !== "idle"}
        onClick={() => void onClick()}
      >
        {phase === "signing-out" ? "Signing out…" : "Sign out"}
      </Button>
      <p role="status" className="auth-note auth-live">
        {unfinished
          ? UNFINISHED
          : held !== null
            ? stillHeld(held, whoseDraft(held.draft, stampSubject()))
            : ""}
      </p>
      {held?.draft && mayCarry(held.draft, stampSubject()) && (
        <Button
          to={resumeCapturePath(held.draft)}
          variant="secondary"
          size="glove"
          className="auth-goto"
          onClick={() => setHeld(null)}
        >
          Go to it
        </Button>
      )}
    </div>
  );
}
