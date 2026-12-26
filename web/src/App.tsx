import { AuthGate } from "./auth/AuthGate";
import { AppRoutes } from "./routes";
import { Chrome } from "./shell/Chrome";
import { RouteErrorBoundary } from "./shell/RouteErrorBoundary";

export function App() {
  return (
    <Chrome>
      <AuthGate>
        <RouteErrorBoundary>
          <AppRoutes />
        </RouteErrorBoundary>
      </AuthGate>
    </Chrome>
  );
}
