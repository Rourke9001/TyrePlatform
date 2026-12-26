# ADR-0005: Environments: staging is production for the pilot

- **Status:** Superseded by ADR-0017
- **Date:** 2026-08-20

## Decision

One Azure environment, named staging, was to serve the pilot until the first outside
customer signed. That is no longer so. ADR-0017 runs staging and production side by side.
It also holds the two parts of this record that are still true: the limit on database
connections, and the subscription both environments sit in.

## Why

A second environment meant a second database bill while the pilot had no users. The reason
ended when real readings came near: they can never be deleted, so they cannot share a
database with test data.
