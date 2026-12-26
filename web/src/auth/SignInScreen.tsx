import { useEffect, useState } from "react";

import { clearOtherDriverMark, otherDriverMarked } from "../api/token";
import { signInDidNotFinish } from "./callback";
import { SignInButton } from "./SignInButton";
import "./auth.css";

export function SignInScreen() {
  const [otherDriver] = useState(otherDriverMarked);
  // React StrictMode runs a state initialiser twice, so the mark is cleared here.
  useEffect(clearOtherDriverMark, []);

  return (
    <section className="auth-screen" aria-labelledby="sign-in-heading">
      <h1 id="sign-in-heading" className="auth-title">
        Sign in
      </h1>
      {otherDriver ? (
        <p role="alert" className="auth-body">
          Inspections captured by another driver are waiting on this phone. They need to sign in
          here to send them before anyone else can use it.
        </p>
      ) : (
        <p className="auth-body">Sign in with the email address your fleet office has for you.</p>
      )}
      {signInDidNotFinish() && (
        <p role="alert" className="auth-body">
          Sign-in did not finish. Try again.
        </p>
      )}
      <SignInButton label="Email me a sign-in code" />
    </section>
  );
}
