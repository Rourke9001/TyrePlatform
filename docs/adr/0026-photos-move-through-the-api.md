# ADR-0026: Photographs move through the API, never straight to blob storage

- **Status:** Accepted (owner, 29 Nov 2026, U257, TYRE-152 comment 14425):
  the upload path ruled on 21 Oct (U147, B2), the read path, the
  NFR-SEC-009 and NFR-PRV-006 errata, the brief's rule 7 change and the
  NFR-PRF-006 note below.
- **Date:** 2026-11-29
- **Deciders:** Rourke
- **Related:** TYRE-152 (this record), TYRE-448, TYRE-449 · ADR-0009,
  ADR-0019 · owner decisions of 23 Sep 2026 (TYRE-143 comment 12993) and
  20 Oct 2026 (TYRE-152 comment 13878), U145, U147 (B1, B2, B3; TYRE-152
  comment 13923) · FR-INS-023, FR-INS-039, FR-INS-041, FR-CFG-020,
  FR-OFF-008, FR-OFF-017, FR-OFF-018, FR-OFF-019, FR-IMP-012, NFR-SEC-005,
  NFR-SEC-009, NFR-PRV-006, NFR-PRF-006, NFR-CST-004, NFR-CST-006,
  NFR-CST-007, NFR-CST-010, NFR-BAK-007 · CLAUDE.md rules 1, 3 and 7

## Context

A driver may photograph any tyre (FR-INS-023), and where a tenant requires
photographs, a flagged tyre gets a photo step (FR-INS-039 as amended,
FR-CFG-020). The office sees each photograph beside its exception and in
the position's history. None of it is built. The `photos` container exists
(`infra/platform.bicep:142-146`), and so does `app.photo` (000001:413),
with a reading foreign key, a `storage_key` and an `upload_state`. No route
writes either.

Five facts make the path a photograph takes a real choice.

- **A photograph never holds the inspection.** FR-OFF-018 uploads
  photographs apart from the inspection, so a failed upload cannot fail
  the submit, and an owed photograph never holds Send (U147, B1). That
  rules out carrying images in the submit, whose body is capped at 1 MiB
  (`api/internal/httpapi/capture.go:403`). A photograph can therefore sit
  on the phone after its inspection has gone, until it is sent.
- **The blob store has no row security.** Tenant isolation lives in the
  database (CLAUDE.md rule 1, NFR-SEC-004). Any principal with a role on the
  container, or any holder of a signature for a blob, reaches that blob
  whatever tenant it belongs to. Whatever the path, a photograph's tenant
  boundary has to be its row in `app.photo`, read under RLS, never a name
  the client supplies.
- **The storage account refuses shared keys.** `allowSharedKeyAccess:
  false` (`infra/platform.bicep:119`) leaves Entra ID and a user delegation
  SAS as the only ways in (TYRE-437, TYRE-438).
- **The signal is weak and the airtime is the driver's.** A compressed
  photograph is about 400 KB (SRS 5.4). On a weak 3G connection that can
  take longer than the client's 10 second request deadline
  (`web/src/api/deadline.ts:6`), every extra round trip is another chance
  to stall (TYRE-389), and the data is paid for from the driver's own
  bundle (NFR-CST-010).
- **The SRS assumed signed URLs.** NFR-SEC-009 says photographic evidence
  is accessible only through signed URLs that expire within 15 minutes, and
  the comment at `infra/platform.bicep:138-141` still says the API hands
  them out.

One engineer builds and runs this. The photographs have to work before
driver training (run queue row 16), and every new origin, role and
protocol step is one more thing to keep working alone.

## Options considered

### Option A: the API carries the bytes both ways

The PWA posts the compressed image to an API route keyed by the
inspection's `client_uuid`, the vehicle and the position. The API binds the
driver's tenant as it does for any write, finds the reading under RLS,
writes the blob with its own managed identity (Storage Blob Data
Contributor on the photos container) and inserts the `app.photo` row in the
same request. The office reads through the API too: the API finds the row
under RLS and streams the blob back, and the page shows it through a
`blob:` URL.

It is attractive because one principal, the API's identity, is the only
thing that touches the container, and the tenant check, the blob and the
row meet in one request. The PWA keeps its one API origin, bearer token
and CORS rules (ADR-0019), so the web CSP gains only `img-src 'self'
blob:`, and the role stays scoped to the container. A row exists only once
its blob does, and the request that writes it can refuse a photograph over
the tenant's per-position limit (NFR-CST-006) on the server.

**Its real downside:** every byte crosses the API. An upload lasts seconds,
not milliseconds, so it counts against NFR-PRF-006's 500 ms for 95% of
requests unless the measure leaves the photo routes out. The API needs a
body limit of its own for the route, and the client a longer deadline for
it. A blob written by a request whose row insert then fails is an orphan
the container keeps for 84 months, unless a retry lands on the same name.
And NFR-SEC-009 as written is not met, since a read through the API is
not a signed URL.

### Option B: the API signs, the PWA talks to storage

The API checks the reading under RLS and returns a user delegation SAS for
one blob name it chooses. The PWA PUTs the image straight to the storage
account and then tells the API it is done. The office reads through a SAS
URL issued the same way.

It is attractive because the bytes never touch the API, API requests stay
small, NFR-SEC-009's 15 minute signed URL is met as written, and a CDN can
sit in front of the reads later (NFR-CST-007).

**Its real downside:** three round trips on a weak signal where Option A
has one, and a row that exists before its blob, so `PENDING` and `FAILED`
become server states with a sweep to clear them. The storage account needs
CORS for the PWA's origin, the web CSP gains the storage origin in both
`connect-src` and `img-src`, and the phone talks to an account that answers
on its public endpoint (TYRE-61). Microsoft documents the action that
requests a user delegation key as one assigned at the storage account or
above, so a role on the container alone would not sign one and the API's
identity would need Storage Blob Delegator on the account as well (to
confirm at the spec). A signature that leaks reads or writes its blob until
it expires, whoever holds it.

### Option C: the bytes go in Postgres

The image is a `bytea` column on `app.photo`, written in the same
transaction as the row.

It is attractive because row security then binds the bytes themselves, and
backups and point-in-time recovery cover them with no storage role at all.

**Its real downside:** about 26 GB a year across 50 tenants (SRS 5.4) in
the database. The backup, the restore rehearsed at about 8 minutes and the
Flexible Server's storage all grow with it, at a price well above blob
storage. NFR-CST-004's tiering and NFR-BAK-007's versioning have nothing
to act on, and the `photos` container goes unused.

## Decision

We will carry every photograph through the API, upload and read alike, so
that the API's managed identity is the only principal on the photos
container and a row in `app.photo`, read under row-level security, is the
only way to a blob (Option A, U147 B2).

This touches tenancy (CLAUDE.md rule 1) and the on-device durability model
(rule 7), and puts a question to rule 3, all below. It touches no money
arithmetic.

## Consequences

**Good:** rule 1 holds by the means it already has. The API builds each
blob name from the bound tenant and the row's own id, and never takes one
from the client. A read resolves the name from a row visible under RLS, so
another tenant's photograph is a 404 by the same route as any other row.
An API test proves that cross-tenant read on the new route, as NFR-SEC-005
asks of every route, and the database suite's isolation sweep already
covers `app.photo`. No storage origin, CORS rule or
account-level role is added, and the account keeps refusing shared keys.
`scripts/deploy-roles.sh` gains one expected row for the API's identity,
the container-scoped data role, in TYRE-152's PR, as its comment already
says. NFR-CST-006's per-position limit is held in the request that writes
the row, not by the client, and a tenant export of photographs
(FR-IMP-012) reads the same rows.

**Bad:**

- **Rule 7 grows by one set.** ADR-0009 and the project brief's rule 7
  keep one form durable on the phone. The owner's 23 Sep decision holds
  photographs on the device and queues them apart from the readings
  (FR-OFF-017/018), so they outlive the submit: a second durable set, in a
  Dexie table apart from the outbox, held until the API acknowledges each
  one. It drains only while the app is open, as the outbox does, never
  through background sync, and nothing comes back down, so it is a queue
  and not a sync engine. The brief's rule 7 names only the in-progress
  inspection, and NFR-PRV-006's notice only that form and a device
  identifier, so this conflicts with both as they stand: NFR-PRV-006 needs
  an erratum adding "and any photographs not yet sent", and the brief needs
  the same change from the owner.
- **NFR-SEC-009 needs its erratum**, raised for the owner on 21 Oct
  (TYRE-152 comment 13997): "accessible only through an authenticated,
  tenant-scoped request: an API read under row-level security, or a signed
  URL expiring within 15 minutes".
- **NFR-PRF-006 needs a note** that leaves the photo routes out of its
  percentiles, or gives them a figure of their own.
- **Rule 3 gets a question the spec answers.** `app.photo` is on check 4's
  UPDATE allow-list and has DELETE revoked (000018). With a row written
  only once its blob exists, `upload_state` has no server meaning left:
  `PENDING` and `FAILED` are the phone's states. The spec decides whether
  the row becomes written once, with UPDATE revoked and the table off the
  allow-list, and whether the blob write refuses to overwrite, so that a
  retried upload neither rewrites evidence nor stacks versions under
  NFR-BAK-007.
- **The owed photograph is recorded at submit.** The inspection is written
  once and its children refuse a later insert (TY020), so "missing for the
  office" (U147, B1) is a fact the submit records. A later photograph
  settles it by existing, never by editing the inspection.
- **New things to keep current:** the Azure SDK's blob and identity
  packages enter `api/go.mod`, under the Go pin check; the route's body
  limit and the client's longer deadline for it; and the CSP's
  `img-src 'self' blob:`. `Permissions-Policy: camera=()` in
  `web/staticwebapp.config.json` must be checked on a device against
  `<input capture>`, as U147's recorded default asks (TYRE-152 comment
  13923).
- **Archived photographs read slowly.** NFR-CST-004 moves photographs to
  the archive tier after 24 months, and an archived blob cannot be read
  until it is rehydrated, which takes hours. The office's read of a
  photograph that old fails until then, under either option. The pilot is
  far inside 24 months.

**Revisit when:** photo uploads take enough of the API's CPU or
connections to move the other routes' 95th percentile; a tenant requires a
photograph on every reading, the 5 TB a year case in SRS 7.11; the office
needs a cache in front of reads (NFR-CST-007); or the storage account moves
behind a private endpoint (TYRE-61), which closes Option B's direct path
and leaves this one as it is.
