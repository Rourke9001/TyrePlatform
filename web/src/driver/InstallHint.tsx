import { useEffect, useId, useState, type RefObject } from "react";

import { readHeldWork } from "../capture/outbox";
import { Banner } from "../ui/Banner";
import { Button } from "../ui/Button";
import {
  deviceOf,
  dismissInstallHint,
  installForm,
  promptInstall,
  readHintDismissed,
  useInstallOffer,
  type HeldState,
} from "./installOffer";

function useHeldWork(enabled: boolean): HeldState {
  const [held, setHeld] = useState<HeldState>("unknown");
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    readHeldWork().then(
      (work) => {
        if (live)
          setHeld(work.draft !== null || work.entries > 0 || work.photos > 0 ? "some" : "none");
      },
      () => {
        if (live) setHeld("unreadable");
      },
    );
    return () => {
      live = false;
    };
  }, [enabled]);
  return held;
}

export function InstallHint({ focusAfter }: { focusAfter: RefObject<HTMLElement | null> }) {
  const offer = useInstallOffer();
  const titleId = useId();
  const device = deviceOf(window);
  const prompt = offer.prompt !== null;
  const dismissed = offer.dismissedHere || readHintDismissed();
  const held = useHeldWork(installForm(device, { prompt, dismissed, held: "none" }) !== null);
  const form = installForm(device, { prompt, dismissed, held });
  if (form === null) return null;

  const done = (act: () => void) => () => {
    focusAfter.current?.focus();
    act();
  };

  return (
    <Banner
      tone="info"
      aria-labelledby={titleId}
      title={
        <h2 id={titleId} className="driver-home__install-title">
          {form === "steps" ? "Add this app to your Home Screen" : "Install this app"}
        </h2>
      }
      actionBelow
      action={
        <div className="driver-home__install-actions">
          {form === "button" && (
            <Button size="glove" variant="secondary" onClick={done(promptInstall)}>
              Install
            </Button>
          )}
          <Button
            size="glove"
            variant={form === "steps" ? "secondary" : "ghost"}
            onClick={done(dismissInstallHint)}
          >
            {form === "steps" ? "Got it" : "No thanks"}
          </Button>
        </div>
      }
    >
      {form === "steps" ? (
        <>
          <p className="driver-home__install-text">
            Tap Share, then Add to Home Screen. If you cannot see Share, tap the menu button (...)
            first.
          </p>
          <p className="driver-home__install-text">
            You will sign in once more when you open it from the Home Screen.
          </p>
        </>
      ) : (
        <p className="driver-home__install-text">
          It opens from your Home screen like any other app.
        </p>
      )}
    </Banner>
  );
}
