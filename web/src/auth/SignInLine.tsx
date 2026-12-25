import { useSyncExternalStore } from "react";

import { bearerMode, onLapse, sessionLapsed } from "../api/token";
import { useOutbox, usePhotoQueue, useSignInToSend } from "../capture/useOutbox";
import { useActor } from "./actorContext";
import { SignInButton } from "./SignInButton";
import "./auth.css";

export function SignInLine() {
  const lapsed = useSyncExternalStore(onLapse, sessionLapsed, () => false);
  const actor = useActor();
  const need = useSignInToSend(useOutbox(), usePhotoQueue());
  const bandOffers = need.inspections + need.photos > 0;
  if (!bearerMode()) return null;
  const shown = lapsed && actor !== null && !bandOffers;
  return (
    <div className={shown ? "auth-line" : undefined}>
      <p role="status" className="auth-body auth-live">
        {shown ? "Your sign-in has run out. Sign in to carry on." : ""}
      </p>
      {shown && <SignInButton label="Sign in" />}
    </div>
  );
}
