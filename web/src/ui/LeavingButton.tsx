import { useLayoutEffect, useRef } from "react";

import { Button, type ButtonAsButton } from "./Button";
import { focusBack, focusBackToPartOf } from "./focusBack";

export function LeavingButton({
  leadsTo = "part",
  onClick,
  ...rest
}: Omit<ButtonAsButton, "ref"> & { leadsTo?: "part" | "page" }) {
  const button = useRef<HTMLButtonElement>(null);
  const pressed = useRef(false);
  useLayoutEffect(() => {
    const own = button.current;
    return () => {
      if (own === null || (!pressed.current && document.activeElement !== own)) return;
      queueMicrotask(leadsTo === "page" ? focusBack : focusBackToPartOf(own));
    };
  }, [leadsTo]);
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
