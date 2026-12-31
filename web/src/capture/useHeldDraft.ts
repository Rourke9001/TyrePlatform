import { useEffect, useState } from "react";

import { readHeldDraft, type HeldDraft } from "./outbox";

export function useHeldDraft(): HeldDraft | null | "reading" {
  const [held, setHeld] = useState<HeldDraft | null | "reading">("reading");
  useEffect(() => {
    let live = true;
    readHeldDraft().then(
      (draft) => {
        if (live) setHeld(draft);
      },
      () => {
        if (live) setHeld(null);
      },
    );
    return () => {
      live = false;
    };
  }, []);
  return held;
}
