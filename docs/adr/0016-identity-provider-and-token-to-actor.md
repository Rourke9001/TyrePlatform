# ADR-0016: Identity provider and token-to-actor resolution

- **Status:** Accepted
- **Date:** 2026-09-30

## Decision

People sign in through Microsoft Entra External ID, with a one-time code sent by email. The
app sends Entra's access token with every request. Go checks the token, and row-level
security proves the tenant that it names.

1. **A person is their Entra `oid`,** with `tid` pinned to our Entra tenant. `sub` differs for
   each app, so it is not used.
2. **Go checks every token** against Entra's published keys: signature, issuer, audience,
   client, version, scope and expiry. The keys come from the discovery address with `?appid=`,
   which Microsoft requires once a claim is mapped.
3. **When sign-in itself cannot work, the answer is 503, not 401.** That covers keys that
   have not loaded, missing settings and an issuer that does not match. A 401 would send a
   driver to a sign-in that cannot help.
4. **The dev header resolver is not in the release binary.** The build leaves it out and
   fails if a trace is found. As a second layer, a build that has it refuses to use it where
   `CONTAINER_APP_NAME` is set.
5. **The tenant is a claim on the person's Entra account,** set when they are added. It is a
   hint. The API binds it and looks the person up by `oid` under row-level security, so a wrong
   tenant finds nobody. A tenant that is not `ACTIVE` is refused after that, so that only its
   own people learn its state. One Entra account belongs to one platform tenant, so a person who
   needs two tenants needs two accounts.
6. **Only the provisioning runbook writes `app.app_user.subject`,** as the database's owning
   role. The app role cannot write the column, so no handler can point a login at another
   person.
7. **The sign-in library's stored user is the only copy of the session,** because keeping a
   second copy in step caused many faults. It sits in `localStorage`, is good for 24 hours at
   most, and goes when Entra refuses a renewal or the person signs out. The app asks for a
   token before each call and renews when it has to.
   - Only a completed sign-in changes whose phone this is. A stored session or a renewal that
     names anyone else is not used.
   - A renewal that takes too long is abandoned and the next call tries again. That is safe,
     because Entra does not revoke a refresh token when it is used. Only a refusal ends the
     session.
   - If the API refuses a token less than a minute old, the app stops calling until somebody
     presses Try again or Sync now, or loads the page again. The API's settings are then wrong,
     and another token would fare no better by itself.
8. **Work held on a phone belongs to the driver who captured it,** and is sent only under
   their session. While it is held, anyone else's sign-in is undone. Phones are personal; this
   is a safety net for a borrowed or reissued phone. It keeps every record attributable to
   its author.
9. **Sign-in events are kept in three places (FR-AUD-004).** Entra's logs have the codes, the
   API's log has refused tokens, and `app.record_session_start()` files a session's first use
   in `app.audit_log`. A refused token has no proven tenant, so it cannot be filed under one.

## Why

- A token on each request keeps the API free of sign-in state and of secrets. A session cookie
  issued by Go lost because it needs a callback, protection against forged requests, and a
  secret to rotate.
- Letting the phone name the tenant lost because a driver who clears the browser is stuck
  until somebody sends the link again.
- Microsoft fixes the session at 24 hours for this kind of app and sign-in, with no setting to
  change it.
- `localStorage`, because a phone closes the browser often and `sessionStorage` would then
  often ask for a new code. MSAL lost for the same reason: since version 4 its cache does not
  outlive the browser unless the person ticks "Keep me signed in".
- The library, oidc-client-ts, ships in the first download and adds about 18 KB. When a
  file that a module imports does not load, Safari keeps the module failed until the page
  reloads, so a later chunk that drops on a weak signal would block sending, sign-in and
  sign-out.

## What this rules out

- An owner-rights function, a second policy on `app.app_user`, or a table outside schema
  `app`, to find a tenant from a sign-in. The claim makes all three needless. ADR-0024 says
  which functions may run with their owner's rights.
- A script from anywhere but the web's own origin. Any script on the page can read the tokens
  in `localStorage`, so the content policy allows none (ADR-0019).
- A new sign-in domain without a wider change: it moves the issuer, the redirect addresses and
  the content security policy together.
