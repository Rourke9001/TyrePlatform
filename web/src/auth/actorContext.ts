import { createContext, useContext } from "react";

import { ApiError } from "../api/apiError";
import { bearerMode } from "../api/token";
import type { Me } from "./me";

export type AuthFailure = "signed-out" | "not-set-up" | "tenant-inactive" | "unavailable" | null;

export function failureOf(error: unknown): AuthFailure {
  if (!(error instanceof ApiError)) return null;
  if (error.status === 401) return "signed-out";
  if (error.status === 403 && error.code === "tenant_inactive") return "tenant-inactive";
  if (error.status === 403 && (error.code === "forbidden" || error.code === "not_provisioned")) {
    return "not-set-up";
  }
  if (error.status === 503 && error.code === "auth_unavailable") return "unavailable";
  return null;
}

export const ACCESS_COPY = {
  "not-set-up": {
    title: "Your account is not set up",
    body: "Ask your fleet office to set up your account.",
  },
  "tenant-inactive": {
    title: "Your company's account is not active",
    body: "This company's account is not active. Contact your fleet office.",
  },
  unavailable: {
    title: "Sign-in is unavailable",
    body: "Sign-in is unavailable right now. Try again shortly.",
  },
} as const;

export interface ActorState {
  actor: Me | null;
  settled: boolean;
  failure?: AuthFailure;
}

export const ActorContext = createContext<ActorState>({
  actor: null,
  settled: false,
});

export function useActor(): Me | null {
  return useContext(ActorContext).actor;
}

export function useGateFailure(): AuthFailure {
  const { actor, settled, failure } = useContext(ActorContext);
  return bearerMode() && actor === null && settled ? (failure ?? null) : null;
}

export function useActorSettled(): boolean {
  return useContext(ActorContext).settled;
}

export function useCan(capability: string): boolean {
  const actor = useActor();
  return actor?.capabilities.includes(capability) ?? false;
}

export function useCanAny(capabilities: readonly string[]): boolean {
  const actor = useActor();
  return (
    actor !== null && capabilities.some((capability) => actor.capabilities.includes(capability))
  );
}
