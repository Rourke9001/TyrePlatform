import { useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { REQUEST_TIMEOUT_SECONDS } from "../api/deadline";
import { useSignal } from "../api/useSignal";
import { focusBack } from "../ui/focusBack";
import { LeavingButton } from "../ui/LeavingButton";
import { mayReloadNow } from "./chunkReload";
import { notShown } from "./notShown";
import { PageNameContext } from "./pageTitle";
import "../auth/auth.css";
import "./shell.css";

const WORDS_AFTER_MS = 1_000;
const LIMIT_MS = REQUEST_TIMEOUT_SECONDS * 1_000;

interface PageOnItsWayProps {
  code: () => Promise<void>;
  askBeside: () => Promise<unknown>;
  reload: () => void;
}

export function PageOnItsWay({ code, askBeside, reload }: PageOnItsWayProps) {
  const name = useContext(PageNameContext);
  const signal = useSignal();
  const [slow, setSlow] = useState(false);
  const [asking, setAsking] = useState(true);
  const [ends, setEnds] = useState(0);
  const here = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);

  const end = () => {
    setAsking(false);
    setEnds((n) => n + 1);
  };
  const openAnew = () => {
    const ifHere = (then: () => void) => () => {
      if (here.current) then();
    };
    askBeside().then(ifHere(reload), ifHere(end));
  };
  const failed = useEffectEvent(() => {
    if (!here.current || ends > 0) return;
    if (mayReloadNow()) openAnew();
    else end();
  });
  const start = useEffectEvent(() => {
    code().catch(() => failed());
  });
  const limitPassed = useEffectEvent(end);

  useEffect(() => {
    here.current = true;
    start();
    const words = setTimeout(() => setSlow(true), WORDS_AFTER_MS);
    return () => {
      here.current = false;
      clearTimeout(words);
    };
  }, []);
  useLayoutEffect(() => {
    const own = heading.current;
    return () => {
      if (document.activeElement === own) queueMicrotask(focusBack);
    };
  }, []);
  useEffect(() => {
    if (!asking) return;
    const limit = setTimeout(() => limitPassed(), LIMIT_MS);
    return () => clearTimeout(limit);
  }, [asking]);

  return (
    <div className="tr-stack">
      <h1 ref={heading} className="auth-title" tabIndex={-1}>
        {name}
      </h1>
      <p role="status" className="auth-live">
        {slow && ends === 0 && "Loading."}
      </p>
      {ends > 0 && (
        <div className="route-error">
          <div className="route-error__words" role="alert">
            <p className="route-error__lead">{notShown(ends > 1, !signal)}</p>
          </div>
          <LeavingButton
            loading={asking}
            onClick={() => {
              setAsking(true);
              openAnew();
            }}
          >
            Try again
          </LeavingButton>
        </div>
      )}
    </div>
  );
}
