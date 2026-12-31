import { useParams } from "react-router";

import { stampSubject } from "../api/token";
import { BackToWork } from "./CaptureDone";
import { mayCarry } from "./sendRules";
import { useHeldDraft } from "./useHeldDraft";

export function CaptureWithoutAccount() {
  const { vehicleId } = useParams();
  const held = useHeldDraft();
  const saved =
    held !== "reading" &&
    held?.vehicleId === vehicleId &&
    held !== null &&
    mayCarry(held, stampSubject());
  return (
    <>
      {saved && <p>Your readings are saved.</p>}
      <BackToWork />
    </>
  );
}
