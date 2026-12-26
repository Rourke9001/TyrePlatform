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

export type ActorState =
  | { status: "loading" }
  | { status: "signed-in"; actor: Me }
  | { status: "failed"; failure: AuthFailure };

export const ActorContext = createContext<ActorState>({ status: "loading" });

export function useActor(): Me | null {
  const state = useContext(ActorContext);
  return state.status === "signed-in" ? state.actor : null;
}

export function useGateFailure(): AuthFailure {
  const state = useContext(ActorContext);
  return state.status === "failed" && bearerMode() ? state.failure : null;
}

export function useActorSettled(): boolean {
  return useContext(ActorContext).status !== "loading";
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
