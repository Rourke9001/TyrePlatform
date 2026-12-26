import type { ErrorCode } from "../api/apiError";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { CheckIcon } from "../ui/icons/Check";
import { CriticalIcon } from "../ui/icons/Critical";
import { heldBy, NOT_ON_TASK_COPY, SERVER_HOLD_COPY, STAMP_HOLD_COPY } from "./outbox";
import "./capture.css";

const SIGNAL_HOLD_DONE =
  "It sends by itself while the app is open with signal. You can close the app.";
const SERVER_HOLD_DONE =
  "The server could not take it yet. It sends by itself while the app is open. You can close the app.";

const SAVED_ON_PHONE =
  "Your inspection is saved on this phone and will send when the signal returns.";

function waitingOn(
  lastStatus: number | null,
  lastCode: ErrorCode | null,
  stampHeld: boolean,
): string {
  if (stampHeld) return STAMP_HOLD_COPY;
  const held = heldBy(lastStatus, lastCode);
  if (held === SERVER_HOLD_COPY) return SERVER_HOLD_DONE;
  return held ?? SIGNAL_HOLD_DONE;
}

export function BackToWork({ block = true }: { block?: boolean }) {
  return (
    <Button to="/my" size="glove" block={block}>
      My inspections
    </Button>
  );
}

export function CaptureDone({
  state,
  lastCode,
  lastStatus,
  stampHeld = false,
  afterFault = false,
}: {
  state: "sent" | "queued" | "failed";
  lastCode: ErrorCode | null;
  lastStatus: number | null;
  stampHeld?: boolean;
  afterFault?: boolean;
}) {
  if (state === "sent") {
    return (
      <section className="cap-screen cap-done" role="status" aria-labelledby="done-heading">
        <p className="cap-done-mark cap-done-mark--ok" aria-hidden="true">
          <Icon icon={CheckIcon} size={48} />
        </p>
        <h1 id="done-heading" className="cap-done-title">
          Inspection sent
        </h1>
        <p className="cap-done-body">The tyre office has it.</p>
        <BackToWork />
      </section>
    );
  }
  if (state === "queued") {
    return (
      <section className="cap-screen cap-done" role="status" aria-labelledby="done-heading">
        <p className="cap-done-mark cap-done-mark--ok" aria-hidden="true">
          <Icon icon={CheckIcon} size={48} />
        </p>
        <h1 id="done-heading" className="cap-done-title">
          Inspection saved
        </h1>
        <p className="cap-done-body">
          {afterFault ? SAVED_ON_PHONE : waitingOn(lastStatus, lastCode, stampHeld)}
        </p>
        <BackToWork />
      </section>
    );
  }
  return (
    <section className="cap-screen cap-done" role="alert" aria-labelledby="done-heading">
      <p className="cap-done-mark cap-done-mark--stop" aria-hidden="true">
        <Icon icon={CriticalIcon} size={48} />
      </p>
      <h1 id="done-heading" className="cap-done-title">
        This one needs the office
      </h1>
      <p className="cap-done-body">
        {lastCode === "TY029"
          ? NOT_ON_TASK_COPY
          : lastCode === "TY003"
            ? "This vehicle was already inspected a short while ago. Your readings are saved. Call the tyre office and they can accept it."
            : "The office could not accept this inspection. Your readings are saved. Call the tyre office."}
      </p>
      <BackToWork />
    </section>
  );
}
