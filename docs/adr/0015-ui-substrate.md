# ADR-0015: The web app is styled with tokens and plain CSS

- **Status:** Accepted
- **Date:** 2026-09-21

ADR-0020 holds what the design looks like. This record holds what it is built from.

## Decision

- `web/src/theme/tokens.ts` holds every colour, size and font. Components read them as CSS
  custom properties, in plain CSS files.
- We write our own components. For a control that is hard to make accessible by hand, a
  headless Radix primitive is allowed, wrapped once in `src/ui/`. One is left, the select in
  `src/ui/legacy/`. A new one needs no new record.
- Charts are our own components, in HTML or SVG, coloured by tokens, with a table behind
  each.
- Office pages load behind `React.lazy`. Capture and the driver's pages do not. A build
  check holds the size of the first download.

## Why

- **One theming system.** A fleet picks one colour, and `deriveBrandTheme` works out the
  shades and the text on it, so that the text stays readable for any colour. A styled
  library brings its own idea of the main colour. It would repeat that work or replace it.
- **The driver pays for the first download**, on a phone at a depot. A component or chart
  library in that download is a cost to every driver. ADR-0009 keeps capture out of any lazy
  load, so what capture imports is always in it.
- **Colour can be checked.** Lint refuses a colour written outside `tokens.ts`. With utility
  classes the choice of colour moves into `className` strings, where nothing reads it.
- **We have few charts.** A chart library brings its own palette and its own weight for a
  few panels.

The price is that every component is ours to build, test and keep accessible.

## What this rules out

- A styled component library, such as Mantine, MUI or Radix Themes.
- Tailwind or another utility-class system.
- A chart library. Look at this again when a chart, such as one over time, costs more to draw
  by hand than a library would.
