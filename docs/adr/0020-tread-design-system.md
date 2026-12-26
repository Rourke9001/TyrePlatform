# ADR-0020: Tread is the design system for the whole web app

- **Status:** Accepted
- **Date:** 2026-10-20

## Decision

Every page is built from Tread: its tokens in `web/src/theme/tokens.ts` and its components in
`web/src/ui/`. ADR-0015 says what they are made of. The drawings are in the
[Tread artifact](https://claude.ai/artifact/ENPBvfmt7wqw6naPwxQZ6c). Where a drawing and the
SRS differ, the SRS wins.

**Themes.** Two, Daylight and Night shift. The choice is Follow phone, Daylight or Night
shift, and Follow phone is the default. It is kept on the device, because it is about the
screen in front of the person. It is read before the first draw by the app's own code, since
the content policy refuses an inline script. Daylight is shown when it cannot be read.

**Brand.** The fleet's colour belongs on the frame only: the bar at the top, the logo tile and
the mark on the open menu item. The main button, the keypad's go key, links, focus rings,
charts and status take Tread's own colours, the same for every fleet.

**Status.** A tyre's condition and a problem's severity share one scale: `ok`, `warn` and
`critical`.

**Type.** One family, Atkinson Hyperlegible, in Next and Mono.

**Shells.** `DriverShell` is for a person without `ViewFleet`, and `AppShell` for everybody
else. A driver has a "My inspections" link on every page but that one, so that somebody on the
wrong truck has a way back.

**The picture of a truck.** Capture and the truck page draw the same plan view, nose up. The
truck page shows each unit's own position numbers. Capture numbers the positions in one run
across the truck and its trailers, as FR-INS-060 asks.

**Capture.**

- Today has no vehicle search. A driver starts only from a task of their own.
- Tread boxes are numbered left to right as seen from above. They are never named outer,
  centre or inner. A place on the truck may be, such as "axle 1, right inner".
- The keypad has no decimal key. A fleet that reads to 0.5 mm gets a half key in place of
  delete.
- The tyre sheet is a region and not a dialog. It fills the screen, the page under it is
  inert, and Close goes back to the truck in one tap.
- The photo step appears only when the fleet's settings ask for a photo of that tyre.
- Capture writes a tread as "4mm" or "4.5mm". The office writes "4.0 mm".

**Touch sizes.** 56 px for a driver's control and 64 px for a keypad key. NFR-USE-004 asks for a
field trial in work gloves and names no size, so the numbers are ours.

**Menu.** Items may be renamed, merged and moved. An old address always opens the page or a
redirect to where its job went, and a redirect keeps the ids and the query. The rigs and
fitments pages leave the menu only when the truck page does every job they do.

## Why

- One set of parts serves drivers and managers. The set before it had nothing made for a
  driver: no glove keypad, no tread boxes and no drawing of a truck.
- A light fleet colour cannot be read as a link. A red one makes a link, a safe button, a
  harmful button and a critical tyre all look the same.
- With one status scale, a colour means the same thing to a driver and to a manager.
- With one picture, a driver and a manager can talk about the same tyre. The place in words
  joins capture's number to the number on the truck page.

## What this rules out

- The fleet's colour inside a page, even when a fleet asks for it.
- A driver's control at the 44 px that suits a desk.

## Still to build

- The main button and the go key still take the fleet's colour, until TYRE-528.
- There is no page to choose the theme, so the app follows the phone, until TYRE-449.
- If drivers in the field trial mix up capture's numbers and the truck page's, choose one way
  to number.
