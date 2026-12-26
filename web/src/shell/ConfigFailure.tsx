import { Button } from "../ui/Button";
import "./shell.css";

export function ConfigFailure({ onRetry, busy = false }: { onRetry: () => void; busy?: boolean }) {
  return (
    <div className="route-error route-error--page">
      <div className="route-error__words" role="alert">
        <p className="route-error__lead">The app could not load its settings.</p>
        <p>Check your signal, then try again.</p>
        <p>Inspections already on this phone are kept.</p>
      </div>
      <Button variant="secondary" loading={busy} onClick={onRetry}>
        {busy ? "Trying…" : "Try again"}
      </Button>
    </div>
  );
}
