# ADR-0026: Photographs move through the API, never straight to blob storage

- **Status:** Accepted
- **Date:** 2026-11-29

## Decision

Every photograph goes through the API, on the way in and on the way out. The
API's managed identity is the only one that the app uses to reach the `photos`
container, and a row in `app.photo`, read under row-level security, is the only
way to an image.

- **The database makes the blob's name**, from the tenant, the inspection and the
  photograph's id. The phone chooses that id and nothing else in the name.
- **A row exists only once its blob does.** The API writes the blob inside the
  transaction that adds the row, and a write that fails takes the row back. So
  `upload_state` is always `UPLOADED`. Waiting and failed are the phone's own
  states.
- **A photograph is written once.** The row is never edited, and the store
  refuses to overwrite a name. A retry finds the blob already there and
  completes the row.
- **Only the user who captured the inspection adds its photographs.** The check
  is on the inspection, not on the driver's trips and tasks, because a photograph
  can arrive after those have ended.
- **A photograph never holds up an inspection.** It is sent after the server has
  the inspection. The submit records that a photograph was asked for, because
  nothing can be added to an inspection later. The office reads "not received"
  from that record and the missing photograph.

## Why

- **Storage has no row-level security.** Whoever holds a role on the container,
  or a signed URL, reaches the blob whatever tenant it belongs to. Through the
  API, the tenant check is the one every other row has.
- **Signed URLs to storage lost.** They would keep the bytes out of the API, but
  one upload would take three round trips on a weak signal. A row would exist
  before its blob, and storage would need its own origin, CORS rules and a wider
  role.
- **Images in Postgres lost.** They would swell the database, its backups and the
  time a restore takes.

## What this rules out

- A signed URL, a storage origin in the web's content policy, and a wider storage
  role for the API.
- Sending a photograph inside the submit, or while its inspection is still a
  draft.
- Treating an upload as a quick request. It takes seconds, so it has its own size
  limit, deadline and rate limit.
- A clean container. A commit that fails after the blob is written leaves a blob
  with no row until the phone retries. Nothing sweeps up one that is never
  retried.

Look at this again if uploads slow the other routes, if a tenant wants a
photograph of every tyre, or if the office needs a cache in front of reads. No
rule archives old photographs yet. NFR-CST-004 asks for one after 24 months, and
an archived photograph cannot be read until it is restored, which takes hours.
