import { useCallback, useEffect, useRef, useState } from "react";

// TYRE-461, WCAG 3.3.1, NFR-USE-007: call the returned function on a failed
// submit, with the form or any element in the dialog that holds the fields.
// After the render that shows the errors, focus goes to the first control in
// that form or dialog with aria-invalid="true" (Field sets it), so the field
// is read with its error. The counter forces a render even when the errors
// were already showing, so a repeated failed submit moves focus again. It is
// not in Field: a Field cannot tell a submit from typing, and moving focus
// on a live error would pull it out of the field being typed in.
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
