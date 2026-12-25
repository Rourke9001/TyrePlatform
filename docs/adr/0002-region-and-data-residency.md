# ADR-0002: Azure region and POPIA data residency

- **Status:** Accepted
- **Date:** 2026-08-20

## Decision

Everything that stores fleet or driver data runs in South Africa North (Johannesburg).
Two parts of the platform sit elsewhere:

- **The web app's files.** Static Web Apps has no South African region, so its resource is
  in West Europe. It holds only the compiled frontend, and no personal information.
- **Sign-in identities.** The Entra External ID tenant offers no South African location, so
  names and email addresses used to sign in rest in European data centres.

Production's database backups are also copied to South Africa West, so they stay in the
country.

## Why

The platform holds names, staff numbers, and where and when a driver was. Customers will
ask where that lives, and the answer is one sentence: driver data stays in South Africa.
It is also the closest region to the fleets.

Sending the sign-in identities to Europe is a cross-border transfer under section 72 of
POPIA. It covers sign-in identity only. Europe is the closest location Microsoft offers,
under its standard safeguards.

A European region was the nearest other choice. It has every Azure service, but all
driver data would cross the border, and each call would take about 150 ms longer.

## What this rules out

- Storing fleet or driver data, logs included, in another country.
- A proxy or service with no South African region in the path of API calls. ADR-0019
  rejected one for this reason.

Look at this again when a customer outside South Africa signs.
