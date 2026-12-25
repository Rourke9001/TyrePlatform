# ADR-0003: Tenancy model

- **Status:** Accepted
- **Date:** 2026-09-29

## Decision

A tenant is a fleet. All tenants share one database and one schema, and row-level security
on `tenant_id` keeps them apart. No other kind of party exists on the platform.

Two things are kept from the start, because neither can be rebuilt later:

- each fleet's consent records;
- which platform catalogue entry a fleet's size, brand or pattern was copied from
  (`platform_catalogue_id`).

## Why

The first product idea included a marketplace where tyre sellers reach fleets. A seller
would see demand across fleets, while a fleet must never see another fleet. The
marketplace is not in the first release, so there is no seller to model.

Adding a `party_type` column now was the nearest other choice. It lost because an unused
column invites design for a product that nobody has committed to.

## What this rules out

A seller, or any party that is not a fleet, stored as a tenant.

Taking up the marketplace is a migration: a party type on `app.tenant`, and a review of
every policy for what a seller may see. Do it before the first seller exists (ADR-0006).
