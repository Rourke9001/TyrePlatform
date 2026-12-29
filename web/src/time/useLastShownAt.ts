import { useEffect, useState } from "react";

import { useActor } from "../auth/actorContext";
import { tenantDayIso } from "./tenantTime";

const ONE_MINUTE = 60_000;

export function useLastShownAt(): number {
  const timeZone = useActor()?.timezone ?? "UTC";
  const [lastShownAt, setLastShownAt] = useState(() => Date.now());
  useEffect(() => {
    const shown = () => {
      if (document.visibilityState === "visible") setLastShownAt(Date.now());
    };
    document.addEventListener("visibilitychange", shown);
    window.addEventListener("focus", shown);
    return () => {
      document.removeEventListener("visibilitychange", shown);
      window.removeEventListener("focus", shown);
    };
  }, []);
  useEffect(() => {
    const day = tenantDayIso(lastShownAt, timeZone);
    const watch = setInterval(() => {
      const now = Date.now();
      if (tenantDayIso(now, timeZone) !== day) setLastShownAt(now);
    }, ONE_MINUTE);
    return () => clearInterval(watch);
  }, [lastShownAt, timeZone]);
  return lastShownAt;
}
