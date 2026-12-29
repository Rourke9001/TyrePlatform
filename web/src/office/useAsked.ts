import { notifyManager } from "@tanstack/react-query";
import { useState } from "react";

import type { Press } from "./page";

export function useAsked<T>(failure: T | null): {
  said: T | null;
  press: Press | undefined;
  ask: (send: () => Promise<unknown>) => void;
} {
  const [last, setLast] = useState<{ failure: T; press: Press } | null>(null);
  if (last !== null && !last.press.asking && failure === null) setLast(null);
  return {
    said: last?.press.asking ? last.failure : failure,
    press: last?.press,
    ask: (send) => {
      if (failure === null) return void send();
      setLast({ failure, press: { asking: true, still: last?.press.still ?? false } });
      const answered = () => setLast({ failure, press: { asking: false, still: true } });
      void send().finally(() => notifyManager.schedule(answered));
    },
  };
}
