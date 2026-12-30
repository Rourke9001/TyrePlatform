import { useEffect, useRef, useState } from "react";

export function useRefused() {
  const [refusal, setRefusal] = useState({ says: "" });
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    line.current?.scrollIntoView({ block: "nearest" });
  }, [refusal]);
  const setRefused = (says: string) => setRefusal({ says });
  return { refused: refusal.says, setRefused, line };
}
