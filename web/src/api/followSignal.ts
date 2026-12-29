import { onlineManager } from "@tanstack/react-query";

import { deadline, REQUEST_TIMEOUT_SECONDS } from "./deadline";

async function ask(): Promise<void> {
  const bound = deadline();
  try {
    await fetch("/config.json", { method: "HEAD", cache: "no-store", signal: bound.signal });
  } finally {
    bound.end();
  }
}

export function followSignal(): void {
  // TanStack Query assumes a signal until the browser reports a change.
  onlineManager.setOnline(navigator.onLine);
  onlineManager.setEventListener((setOnline) => {
    const back = () => setOnline(true);
    const gone = () => setOnline(false);
    const doubtTheBrowser = () => {
      if (onlineManager.isOnline() || document.visibilityState === "hidden") return;
      ask().then(back, () => undefined);
    };
    window.addEventListener("online", back);
    window.addEventListener("offline", gone);
    window.addEventListener("visibilitychange", doubtTheBrowser);
    const watch = setInterval(doubtTheBrowser, REQUEST_TIMEOUT_SECONDS * 1_000);
    return () => {
      window.removeEventListener("online", back);
      window.removeEventListener("offline", gone);
      window.removeEventListener("visibilitychange", doubtTheBrowser);
      clearInterval(watch);
    };
  });
}
