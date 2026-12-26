import type { ReactNode } from "react";

import { AccessScreen } from "./AccessScreen";
import { useGateFailure } from "./actorContext";
import { SignInScreen } from "./SignInScreen";

export function AuthGate({ children }: { children: ReactNode }) {
  const failure = useGateFailure();

  if (failure === null) return <>{children}</>;
  if (failure === "signed-out") return <SignInScreen />;
  return <AccessScreen failure={failure} />;
}
