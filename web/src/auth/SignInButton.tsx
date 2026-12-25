import { useState } from "react";

import { Button } from "../ui/Button";
import { signIn } from "./oidc";
import "./auth.css";

async function startSignIn(): Promise<void> {
  await signIn(`${window.location.pathname}${window.location.search}`);
}

export function SignInButton({ label }: { label: string }) {
  const [failed, setFailed] = useState(false);
  const [pending, setPending] = useState(false);
  return (
    <div className="auth-action">
      <Button
        variant="primary"
        size="glove"
        aria-disabled={pending}
        onClick={() => {
          if (pending) return;
          setFailed(false);
          setPending(true);
          startSignIn().then(
            () => setPending(false),
            () => {
              setFailed(true);
              setPending(false);
            },
          );
        }}
      >
        {pending ? "Opening sign-in…" : label}
      </Button>
      {failed && (
        <p role="alert" className="auth-note">
          Could not start sign-in. Find signal and try again.
        </p>
      )}
    </div>
  );
}
