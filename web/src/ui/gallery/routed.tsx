import type { ReactNode } from "react";
import { MemoryRouter, useInRouterContext } from "react-router";

export function Routed({ children }: { children: ReactNode }) {
  return useInRouterContext() ? children : <MemoryRouter>{children}</MemoryRouter>;
}
