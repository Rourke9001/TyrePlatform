import type { ReactNode } from "react";

import { useActor, useCan } from "../auth/actorContext";
import { Button } from "../ui/Button";
import "../auth/auth.css";

export function NoEntry({ title, children }: { title: string; children: ReactNode }) {
  const actor = useActor();
  const office = useCan("ViewFleet");
  return (
    <section className="auth-screen" aria-labelledby="no-entry-heading">
      <h1 id="no-entry-heading" className="auth-title" tabIndex={-1}>
        {title}
      </h1>
      <p className="auth-body">{children}</p>
      {actor === null || office ? (
        <Button to="/">Back to the first page</Button>
      ) : (
        <Button to="/my" size="glove">
          My inspections
        </Button>
      )}
    </section>
  );
}
