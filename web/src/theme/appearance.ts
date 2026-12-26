import { useSyncExternalStore } from "react";

import type { ThemeName } from "./tokens";

export type Appearance = "system" | "light" | "dark";

export const APPEARANCE_KEY = "tyre.appearance";

const DARK_QUERY = "(prefers-color-scheme: dark)";

function isAppearance(value: string | null): value is Appearance {
  return value === "system" || value === "light" || value === "dark";
}

export function readAppearance(storage?: Storage): Appearance {
  try {
    const value = (storage ?? window.localStorage).getItem(APPEARANCE_KEY);
    return isAppearance(value) ? value : "system";
  } catch {
    return "light";
  }
}

export function writeAppearance(appearance: Appearance, storage?: Storage): void {
  try {
    (storage ?? window.localStorage).setItem(APPEARANCE_KEY, appearance);
  } catch {
    // The choice still applies to this session.
  }
}

export function resolveTheme(appearance: Appearance, prefersDark: boolean): ThemeName {
  if (appearance === "system") return prefersDark ? "dark" : "light";
  return appearance;
}

function applyTheme(root: HTMLElement, theme: ThemeName): void {
  root.setAttribute("data-theme", theme);
}

let current: Appearance | undefined;
let page: Window | null = null;
const listeners = new Set<() => void>();

function preference(): Appearance {
  current ??= readAppearance();
  return current;
}

function applyCurrent(): void {
  const win = page ?? window;
  const prefersDark = win.matchMedia(DARK_QUERY).matches;
  applyTheme(win.document.documentElement, resolveTheme(preference(), prefersDark));
}

function storageOf(win: Window): Storage | null {
  try {
    return win.localStorage;
  } catch {
    return null;
  }
}

export function startAppearance(win: Window = window): () => void {
  const storage = storageOf(win);
  current = storage ? readAppearance(storage) : "light";
  page = win;
  const query = win.matchMedia(DARK_QUERY);
  const onChange = () => {
    applyCurrent();
  };
  applyCurrent();
  query.addEventListener("change", onChange);
  return () => {
    query.removeEventListener("change", onChange);
    if (page === win) page = null;
  };
}

function setAppearance(appearance: Appearance): void {
  current = appearance;
  writeAppearance(appearance, storageOf(page ?? window) ?? undefined);
  applyCurrent();
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAppearance(): [Appearance, (appearance: Appearance) => void] {
  return [useSyncExternalStore(subscribe, preference), setAppearance];
}
