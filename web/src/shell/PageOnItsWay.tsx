import { useEffect, useState } from "react";

import { useSignal } from "../api/useSignal";
import { LeavingButton } from "../ui/LeavingButton";
import { notShown, PAGE_CODE_LIMIT_MS } from "./pageCode";
import "./shell.css";

export function PageOnItsWay() {
  const [asking, setAsking] = useState(true);
  const [limitsPassed, setLimitsPassed] = useState(0);
  const signal = useSignal();
  useEffect(() => {
    if (!asking) return;
    const limit = setTimeout(() => {
      setAsking(false);
      setLimitsPassed((n) => n + 1);
    }, PAGE_CODE_LIMIT_MS);
    return () => clearTimeout(limit);
  }, [asking]);

  if (limitsPassed === 0) return <p role="status">Loading.</p>;
  return (
    <div className="route-error">
      <div className="route-error__words" role="alert">
        <p className="route-error__lead">
          {notShown({ noSignal: !signal, still: limitsPassed > 1 })}
        </p>
      </div>
      <LeavingButton loading={asking} onClick={() => setAsking(true)}>
        Try again
      </LeavingButton>
    </div>
  );
}
