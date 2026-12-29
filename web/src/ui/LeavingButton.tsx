import { useLayoutEffect, useRef } from "react";

import { Button, type ButtonAsButton } from "./Button";
import { focusBack } from "./focusBack";

export function LeavingButton({ onClick, ...rest }: Omit<ButtonAsButton, "ref">) {
  const button = useRef<HTMLButtonElement>(null);
  const pressed = useRef(false);
  useLayoutEffect(() => {
    const own = button.current;
    return () => {
      if (pressed.current || document.activeElement === own) queueMicrotask(focusBack);
    };
  }, []);
  return (
    <Button
      {...rest}
      ref={button}
      onClick={(event) => {
        pressed.current = true;
        onClick?.(event);
      }}
    />
  );
}
