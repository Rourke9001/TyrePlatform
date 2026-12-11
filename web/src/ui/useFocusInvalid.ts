import { useCallback, useEffect, useRef, useState } from "react";

// TYRE-461, WCAG 3.3.1, NFR-USE-007: on a failed submit, focus goes to the
// first aria-invalid control (Field sets it) in the form or dialog holding
// `from`, once the errors have rendered, so it is read with its error. The
// counter forces that render when the errors already showed. Not in Field,
// which cannot tell a submit from typing and would pull focus off a live error.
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
