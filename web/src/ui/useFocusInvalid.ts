import { useCallback, useEffect, useRef, useState } from "react";

export function useFocusInvalid(): (from: Element) => void {
  const scope = useRef<Element | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (attempt === 0) return;
    scope.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [attempt]);

  return useCallback((from: Element) => {
    scope.current = from.closest('form, [role="dialog"]') ?? from;
    setAttempt((n) => n + 1);
  }, []);
}
