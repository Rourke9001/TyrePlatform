import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { bearerMode, lastKnownSubject, stampSubject } from "../api/token";
import { draftPath } from "../capture/draft";
import { heldCount, type HeldDraft, type HeldWork } from "../capture/outbox";
import { mayCarry } from "../capture/sendRules";
import { Button } from "../ui/Button";
import { signOut } from "./oidc";
import "./auth.css";

// U270: photographs alone get their own sentence; beside an inspection they
// are named after it.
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

// U108: the refusal names the fix. A draft never sends by itself, so for a
// draft the fix is to finish it, or for another driver's draft, which this
// driver may not carry, to leave it to them (U283, TYRE-487 MR-1). A draft
// named for nobody has no fix to name, since no screen clears one
// (TYRE-501 #278 F1).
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

// U104: a draft is carried only by the driver stamped on it, so an unstamped
// one that is not legacy is carried by nobody, and the refusal must not tell
// anyone to finish it (TYRE-501 #278 F1).
function whoseDraft(draft: HeldDraft | null, subject: string | null): Whose {
  if (draft === null) return "mine";
  if (draft.driverSubject === null && !draft.legacy) return "nobody";
  return mayCarry(draft, subject) ? "mine" : "other";
}

// PD-S3: refused while anything is held, a draft, an outbox entry in any
// state or a photograph (U270). The guard lives here and not in signOut(),
// because the U104 undo has to sign a person out while another driver's work
// is held. A storage read that fails holds nothing, so sign-out goes ahead
// (heldCount).
// NFR-USE-004: the driver's bar takes the glove size; the manager's header
// keeps the 44px floor.
export function SignOutButton({ size = "md" }: { size?: "md" | "glove" }) {
  const queryClient = useQueryClient();
  const [held, setHeld] = useState<HeldWork | null>(null);
  // signOut() clears everything local before it can reject, and its resolve
  // is a navigation a bfcache restore can undo, so the button settles on
  // either and the next render re-reads the subject (TYRE-317).
  const [phase, setPhase] = useState<"idle" | "checking" | "signing-out">("idle");
  if (!bearerMode() || lastKnownSubject() === null) return null;

  async function onClick() {
    if (phase !== "idle") return;
    setPhase("checking");
    // Emptied first so a repeat refusal with the same count is announced
    // again by the live region.
    setHeld(null);
    try {
      const work = await heldCount();
      if (work.draft !== null || work.entries > 0 || work.photos > 0) {
        setHeld(work);
        return;
      }
      // Only now does the label say "Signing out": until the guard passes it
      // may still refuse (U109).
      setPhase("signing-out");
      try {
        await signOut();
      } catch {
        // Rejected after the local clear, so signed out locally.
      }
      // Settled with the page still here, so the cached actor goes and
      // /api/me is asked again (spec section 4, Signing out).
      void queryClient.resetQueries();
    } finally {
      setPhase("idle");
    }
  }

  return (
    <div className="auth-signout">
      {/* aria-disabled, so a focused button keeps keyboard focus while the
          guard reads storage. */}
      <Button
        variant="secondary"
        size={size}
        aria-disabled={phase !== "idle"}
        onClick={() => void onClick()}
      >
        {phase === "signing-out" ? "Signing out…" : "Sign out"}
      </Button>
      <p role="status" className="auth-note auth-live">
        {held !== null ? stillHeld(held, whoseDraft(held.draft, stampSubject())) : ""}
      </p>
      {/* TYRE-319: the way back to the held inspection. Outside the live
          region, so the refusal is announced once, and a plain anchor for
          BackToWork's reason (CaptureDone.tsx). Another driver's draft gets
          no link, as it gets no Continue on Today (DriverHome.tsx). */}
      {held?.draft && mayCarry(held.draft, stampSubject()) && (
        <a className="auth-goto" href={draftPath(held.draft)}>
          Go to it
        </a>
      )}
    </div>
  );
}
