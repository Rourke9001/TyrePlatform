import type { ReactNode } from "react";

import { useCan } from "./actorContext";

export function RequireCapability({
  capability,
  children,
}: {
  capability: string;
  children: ReactNode;
}) {
  return useCan(capability) ? <>{children}</> : null;
}
