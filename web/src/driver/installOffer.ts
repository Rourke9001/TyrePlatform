import { useSyncExternalStore } from "react";

export type InstallForm = "steps" | "button";

export type HeldState = "unknown" | "none" | "some" | "unreadable";

export interface InstallDevice {
  standalone: boolean | undefined;
  maxTouchPoints: number;
  displayStandalone: boolean;
}

interface InstallPromptEvent extends Event {
  prompt(): Promise<unknown>;
}

export interface OfferState {
  readonly prompt: InstallPromptEvent | null;
  readonly dismissedHere: boolean;
}

export const INSTALL_HINT_KEY = "tyre.install-hint";

export interface DeviceSource {
  readonly navigator: { readonly maxTouchPoints: number; readonly standalone?: boolean };
  matchMedia(query: string): { readonly matches: boolean };
}

export function deviceOf(win: DeviceSource): InstallDevice {
  return {
    standalone: win.navigator.standalone,
    maxTouchPoints: win.navigator.maxTouchPoints,
    displayStandalone: win.matchMedia("(display-mode: standalone)").matches,
  };
}

export function installForm(
  device: InstallDevice,
  state: { prompt: boolean; dismissed: boolean; held: HeldState },
): InstallForm | null {
  if (device.standalone === true || device.displayStandalone) return null;
  if (state.dismissed || state.held !== "none") return null;
  if (state.prompt) return "button";
  if (device.standalone !== undefined && device.maxTouchPoints > 1) return "steps";
  return null;
}

export function readHintDismissed(storage?: Storage): boolean {
  try {
    return (storage ?? window.localStorage).getItem(INSTALL_HINT_KEY) === "dismissed";
  } catch {
    return false;
  }
}

const CLEARED: OfferState = { prompt: null, dismissedHere: false };

let snapshot: OfferState = CLEARED;
let kept: InstallPromptEvent | null = null;
let prompted = false;
let dismissedHere = false;
const listeners = new Set<() => void>();

function publish(): void {
  snapshot = { prompt: kept, dismissedHere };
  listeners.forEach((listen) => {
    listen();
  });
}

export function startInstallOffer(win: Window = window): () => void {
  const onPrompt = (event: Event) => {
    event.preventDefault();
    if (prompted) return;
    kept = event as InstallPromptEvent;
    publish();
  };
  const onInstalled = () => {
    if (kept === null) return;
    kept = null;
    publish();
  };
  win.addEventListener("beforeinstallprompt", onPrompt);
  win.addEventListener("appinstalled", onInstalled);
  return () => {
    win.removeEventListener("beforeinstallprompt", onPrompt);
    win.removeEventListener("appinstalled", onInstalled);
    kept = null;
    prompted = false;
    dismissedHere = false;
    snapshot = { prompt: null, dismissedHere: false };
  };
}

export function readInstallOffer(): OfferState {
  return snapshot;
}

export function useInstallOffer(): OfferState {
  return useSyncExternalStore(
    (listen) => {
      listeners.add(listen);
      return () => listeners.delete(listen);
    },
    readInstallOffer,
    () => CLEARED,
  );
}

export function dismissInstallHint(storage?: Storage): void {
  dismissedHere = true;
  publish();
  try {
    (storage ?? window.localStorage).setItem(INSTALL_HINT_KEY, "dismissed");
  } catch {
    // The dismissal still holds for this page.
  }
}

// Chrome allows prompt() only during the tap, and once per event.
export function promptInstall(): void {
  const event = kept;
  if (event === null) return;
  try {
    event.prompt().catch(() => undefined);
  } catch {
    // The browser refused, and the hint still goes.
  }
  kept = null;
  prompted = true;
  publish();
}
