import { Button } from "../ui/Button";
import "./shell.css";

export function ConfigFailure({ onRetry, busy = false }: { onRetry: () => void; busy?: boolean }) {
  return (
    <div className="route-error route-error--page" role="alert">
      <p className="route-error__lead">The app could not load its settings.</p>
      <p>Check your signal, then try again.</p>
      <p>Inspections already on this phone are kept.</p>
      <Button variant="secondary" aria-disabled={busy} onClick={onRetry}>
        {busy ? "Trying…" : "Try again"}
      </Button>
    </div>
  );
}
