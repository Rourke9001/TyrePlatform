# ADR-0009: Client platform and on-device data

- **Status:** Accepted
- **Date:** 2026-08-22

## Decision

The app is an installable web app that reads online and holds the driver's own
work on the phone until the server has it.

1. **One web app for Android and iPhone.** It installs from one static manifest,
   with no service worker. Every fleet gets the same file, so the manifest
   carries no fleet's name or colour, and no `theme_color`. An iPhone driver is
   shown the steps for Add to Home Screen. An Android driver gets a button,
   because Chrome's own prompt could appear over a capture.
2. **The fleet's records are never stored on the phone.** Vehicles, tyres and
   history are fetched and kept in memory.
3. **What the driver enters is stored on the phone at once.** The draft, each
   inspection waiting to send and each photograph waiting to send stay until the
   server has them.
4. **The outbox sends while the app is open, or on "Sync now".** It retries a
   failure that waiting can cure for as long as it takes, at most 30 minutes
   apart, so an inspection can arrive hours or days after it was captured. It
   does not retry by itself a refusal that waiting cannot change. It keeps that
   inspection and tells the driver.
5. **What a driver needs to capture ships in the first download**, never behind a
   lazy fetch. A chunk that fails to load on a weak signal needs a page reload,
   and a reload without signal loses the page.
6. **No web push in the first release.** The driver sees what is due on opening
   the app, and the office phones about a late inspection.

## Why

- **A lost walk-round loses the driver.** Someone who has read every tyre on a
  rig and sees it vanish will not do it again, and the readings come from
  drivers. So an app with no buffer lost, although it was the simplest.
- **A full offline database cost the most and suited iPhones the least.** It
  needs a sync engine and rules for conflicts. Safari has no background sync, and
  it can delete a site's data after seven days without a visit. It would also put
  a fleet's records on a phone that belongs to the driver.
- **A service worker would not earn its place.** It adds a second cache and an
  update cycle to reason about, and its first install uses the same weak signal.
  The app installs without one.
- **Phones are personal.** Nobody manages them, so an app store and two native
  apps would cost one engineer a lot and gain little.

## What this rules out

- A service worker, a sync engine, background sync, and a stored copy of the
  fleet's records.
- Opening or reloading the app without signal, or starting on a truck whose data
  it has not fetched. Finishing an inspection that is open needs no signal.
- Moving work from Safari into the installed app. On an iPhone the two do not
  share storage, so installing means signing in again, and work held in Safari
  stays there. The installed app is exempt from the seven-day rule.
- Leaving unsent inspections unmentioned. The app warns after two days.
- `dexie-react-hooks`. Its types need packages that the app does not have.

Look at this again if drivers often have no signal when they start, if phoning
about late inspections stops working, or if iPhones become the main phone.
