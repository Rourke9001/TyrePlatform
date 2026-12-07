# Photographs: the server, the phone's queue and the office's read (TYRE-152, first PR), design

**Date:** 2026-12-07 · **Ticket:** TYRE-152, its first PR (run queue row 11;
U147 B1 to B3 and C4, comment 13923) · **Authority:** SRS v1.4 §3.2
(IR-HW-002, IR-HW-004), §3.3 (IR-SW-003), §4.4 (FR-CFG-020), §4.8
(FR-INS-023, 039, 041), §4.9 (FR-OFF-008, 017, 018, 019), §5.1 to §5.4,
§7.1 (NFR-PRF-005, 006), §7.5 (NFR-SEC-005, 009), §7.6 (NFR-PRV-006), §7.9
(NFR-BAK-007), §7.11 (NFR-CST-004, 006, 007, 010), Appendix B (UC-01 step 6,
UC-02 step 2), Appendix H.1 and H.2, each as amended by the errata rows that
name TYRE-152, TYRE-448 and TYRE-449; the project brief §3 and §7 rule 7
(page 10321923 v3); ADR-0009, ADR-0019, ADR-0022, ADR-0026; owner decisions
of 23 Sep 2026 (TYRE-143 comment 12993) and 20 Oct 2026 (TYRE-152 comment
13878); owner rulings U145, U147, U257, U270 and U271.

The driver's photo screens (the camera step, the thumbnails, the review's
owed list) are a later PR of the same key. They ride run queue row 16, the
capture slice, with TYRE-448, and are not designed here.

## Intent

The capture app warns a driver about an uneven tyre and tells them to take a
photograph of it. It has no camera, no queue and nowhere to send one. The
office, looking at an exception, sees numbers and has to take them on trust
or walk out to the truck.

ADR-0026 settled the path a photograph takes: through the API both ways, so
that the API's own identity is the only thing that touches the container and
a row in `app.photo`, read under row-level security, is the only way to an
image. This PR builds everything on that path except the driver's screens:
the route that receives a photograph and the one that serves it, the role
and settings the API needs to reach storage, the tenant settings that decide
when a photograph is asked for, the store on the phone that holds each
photograph until the API has it, and the two office pages that show them.

It is built ahead of the screens on purpose (U147 B3). The capture slice is
the last PR before driver training, and it should be fitting screens to a
path that already works, not finding out that the storage role or the
upload does not.

## What exists today

- `app.photo` exists and has never been written
  (`db/migrations/000001_init.up.sql:413-421`): `reading_id`, `storage_key`,
  `captured_at`, `size_bytes` and an `upload_state` of `PENDING`, `UPLOADED`
  or `FAILED`. It has forced row-level security, the DR-013 stamp columns
  (000017) and a composite foreign key to its reading (000004). The app role
  may insert and update every column; only `DELETE` is revoked
  (`000018:53`), and the table sits on the suite's UPDATE allow-list
  (`db/tests/004_tests.sql:146`). No seed plants a row, so the suite's
  isolation sweep enrols the table and proves nothing about it.
- A reading is unique on `(inspection_id, position_id, vehicle_id)` and an
  inspection on `(tenant_id, client_uuid)` (`000001:339, :358`).
  `app.submit_inspection` returns the inspection's id and nothing about its
  readings. `inspection.user_id` is the user who captured it.
- The API has no blob client. `api/go.mod` carries no Azure SDK, the only
  body limits are 16 KiB and the submit's 1 MiB
  (`api/internal/httpapi/capture.go:403`), no handler streams a response,
  and the server sets one timeout, `ReadHeaderTimeout`
  (`api/cmd/api/main.go:292-300`). Every route runs as `app_login` with the
  tenant and actor bound per transaction (`api/internal/store/store.go`).
- The `photos` container exists, private, on an account that refuses shared
  keys, with versioning and 30-day delete retention
  (`infra/platform.bicep:106-146`). The API's identity is user-assigned
  (`id-tyre-api-<env>`) and holds no storage role. The comment above the
  container still describes signed URLs. `infra/app.bicep:111-127` passes
  the API no storage setting, and `scripts/deploy-roles.sh:67-75` expects
  exactly two role rows for that identity.
- No tenant setting about photographs exists.
- On the phone, one Dexie database, `tyre-capture`, at version 2, holds the
  draft and the outbox (`web/src/capture/draft.ts:85-110`). Only
  `capture/outbox.ts`, `capture/draft.ts` and `capture/useOutbox.ts` may
  open Dexie, and only `src/api/` may call `fetch` (`web/eslint.config.js`).
  The API client sends and reads JSON only and gives every request the same
  10 second deadline (`web/src/api/client.ts:54`, `deadline.ts:6`).
- The outbox drains on app open, on `online`, on a 30 second pulse, on "Sync
  now" and after a sign-in, never through background sync. Sign-out is
  refused while a draft or an outbox entry is held
  (`web/src/auth/SignOutButton.tsx`), and `OutboxIndicator` renders nothing
  when the outbox is empty.
- `PhotoCapture` and `PhotoGallery` exist as Tread components in
  `web/src/ui/`, with tests and gallery samples. Nothing mounts either.
- The office has no exception side sheet and no position history. One
  exception opens on its own page (`web/src/dashboard/ExceptionRecord.tsx`),
  and one inspection on `web/src/fleet/unit/InspectionPage.tsx`, whose
  readings carry `readingId`. `app.v_exception_record` carries
  `raised_inspection_id`, `inspection_id`, `vehicle_id` and position codes
  as text, and no reading id (`000068`).
- The web origin's CSP has no `img-src`, so an image from a `blob:` URL is
  blocked in production (`web/staticwebapp.config.json:21`).

## Goals

1. A photograph taken on the phone reaches the server through one API
   request, apart from its inspection, and a failed or slow upload never
   fails, delays or blocks an inspection's submit (FR-OFF-018, NFR-PRF-005).
2. The phone holds each photograph durably until the API acknowledges it,
   compressed before it is stored (FR-OFF-017), and sends it only under the
   driver who took it (rule 7 as amended, U104).
3. A photograph's record is evidence: written once, never edited, never
   overwritten in storage (rule 3, U271).
4. One tenant can never read or write another tenant's photograph, by any
   route (rule 1, NFR-SEC-005, NFR-SEC-009).
5. The office sees a tyre's photographs on the exception's page and on the
   inspection's page (UC-02 step 2, U270).
6. Whether photographs are required, how many a position may carry and how
   hard they are compressed are tenant configuration (FR-CFG-020,
   NFR-CST-006, FR-OFF-017, rule 5), and they reach the phone with the rest
   of the capture configuration.
7. Staging can be shown to reach the container, with the role in place,
   without a driver's screen.

## Non-goals

- **The driver's photo screens.** The camera step on a flagged tyre, the
  Photo button on every tyre, thumbnails and their states, "Next tyre, photo
  later" and the review's owed list are row 16's. This PR ships the modules
  they call and no caller in the capture flow. The FR-INS-041 warning keeps
  its present wording until then.
- **Recording an owed photograph at submit, and showing "not received" to
  the office** (U147 B1). Nothing can owe a photograph until the photo step
  exists, and the record needs a new version of `app.submit_inspection`, so
  it lands with the step in row 16 (Lead's call 1).
- **Deferring upload to Wi-Fi** (FR-OFF-019). After the pilot, TYRE-449.
- **Storage tiering and retention** (NFR-CST-004, §5.3's 84 months,
  NFR-PRV-009). The container gets no lifecycle policy here. The pilot is
  far inside 12 months, and Appendix H.1 does not name cost efficiency.
- **A cache in front of reads** (NFR-CST-007) and **photographs in a tenant
  export** (FR-IMP-012): both are Should and deferred by Appendix H.2.
- **Thumbnails made on the server**, image formats other than JPEG, and any
  reading of a photograph's content.
- **A sweep for blobs with no row.** ADR-0026 accepts them.
- **An editing screen for the settings.** They are set at provisioning, as
  every other key is today.
- **A driver reading a photograph back from the server.** The phone shows
  its own copy while it holds one.

## Anti-goals

- A photograph that holds up, fails or is carried inside an inspection's
  submit.
- A photograph on the phone that is deleted before the API has acknowledged
  it, or one that is lost because a retry gave up.
- A blob name, a tenant or a storage path taken from the client.
- A second way to an image: a signed URL, a public container, a storage
  origin in the web CSP, or a role wider than the container.
- An image replaced or edited after it is stored, or a second version
  stacked under the same name.
- A new capture-entry dependency the driver's flow waits on, or a module
  the capture route reaches only through a dynamic import.
- A slow upload that holds a database connection while the bytes arrive.

## Constraints

- **Rule 1.** The tenant boundary of a photograph is its row. The storage
  name is built in SQL from the bound tenant, and a read resolves the name
  from a row visible under RLS. Every new view is `security_invoker`. No new
  definer function.
- **Rule 3.** `app.photo` becomes insert-only for the app role, held by a
  revoke and by a trigger that binds every role, as 000069 did for
  configuration. Readings and inspections are not touched: a photograph is a
  new row beside a reading, and the TY020 seal must keep letting one arrive
  after its inspection.
- **Rule 5.** The requirement, the per-position limit and the compression
  figures are configuration keys. The body cap and the deadlines are
  transport limits and are constants, as the submit's cap is.
- **Rule 6.** `captured_at` is stored UTC.
- **Rule 7 and ADR-0009.** No background sync, no service worker, nothing
  replicated down. The photograph store is a queue, not a sync engine.
- **ADR-0022.** Only `src/api/` calls `fetch`. Dexie stays behind the
  capture data modules, and the list that names them grows by one file.
- **The capture bundle.** New capture modules load with the entry. The PR
  names the bytes they add against the ceilings in `web/bundle-budget.json`.
- **Configuration rows are written once** (000069). A new key reaches
  existing tenants as a first row at `-infinity`, in a migration, as
  `000067:1586-1598` did.
- **Tests never write to BAC.** Browser tests type in Sandbox Fleet.

## Approaches

The path itself is ADR-0026's Option A and is not reopened. Three choices
inside it were open.

**How the row and the blob are kept in step.**

- *A. Row first, blob inside the same transaction, deterministic name
  (chosen).* The request reads the whole body first. Then, in one
  transaction, a SQL function inserts the row and returns the storage name;
  the API writes the blob under that name with a create-only condition; the
  transaction commits. A blob failure rolls the row back. A commit that
  fails after the blob is written leaves a blob with no row, and the phone's
  retry lands on the same name, finds the blob already there and completes
  the row. The row exists only if the blob does, so `PENDING` and `FAILED`
  never exist on the server.
- *B. Blob first, then the row.* Simpler to read, but the limit, the reading
  lookup and the uploader check would run after bytes are already stored, so
  every refused upload leaves a blob.
- *C. Row as `PENDING`, blob, then an update to `UPLOADED`.* What the 000001
  column anticipated. It needs UPDATE on evidence and a sweep for rows whose
  blob never arrived, which is the mutable state ADR-0026 set out to avoid.

**How the Go code reaches storage, and how it is tested.**

- *A. A small interface with two implementations (chosen).* `Put` (create
  only) and `Get` (a stream). One implementation is the Azure SDK's block
  blob client under the API's managed identity. The other writes files under
  a directory and is compiled only into the `devheader` build that local
  runs, the Go tests and the browser tests already use. The Azure
  implementation is tested against a local fake HTTP server through the
  SDK's transport option, and proved live by a startup probe (D9).
- *B. Azurite in CI.* It supports bearer tokens only over HTTPS with a
  supplied certificate, checks neither the token's signature nor any
  permission, and its errors differ from the service's, so it would prove
  neither the role nor the create-only refusal while adding a service to
  three CI jobs and the local stack.
- *C. The SDK client called from the handlers.* No seam for a test, and
  every API test of the photo routes would need a storage service.

**What the phone stores.**

- *A. The compressed bytes as an `ArrayBuffer`, in a third Dexie table
  (chosen).* WebKit has a history of faults with `Blob` values kept in
  IndexedDB, including one in 2026 where a request body built from a stored
  `Blob` was sent empty. Stored bytes have neither fault, and the request
  body is built from them at send time.
- *B. A `Blob`, as Dexie's maintainers prefer where it works.* Fewer copies,
  and the faults above.
- *C. A second database.* Nothing gained: the draft, the outbox and the
  photographs have to change together in one transaction.

## Settled by the owner

- A photograph is asked for only on a flagged tyre and only where the tenant
  requires one; a Photo button is on every tyre; nothing about a photograph
  holds Send (23 Sep, 20 Oct, U147 B1).
- Photographs send on any connection (20 Oct).
- Photographs move through the API both ways (U147 B2, ADR-0026, U257).
- The server, the queue and the office's read are built now and the screens
  with the capture slice (U147 B3).
- **U270, 7 Dec 2026.** The office sees photographs on the exception's page
  and on the inspection's page. All three of FR-CFG-020's values are stored
  and every tenant starts at optional. Sign-out is refused while a
  photograph has not been sent.
- **U271, 7 Dec 2026.** The SRS rows below.

## The design

### D1. The record

Migration 000070 changes `app.photo`, which is empty in every environment
(the migration refuses to run if it is not):

- `client_uuid uuid NOT NULL`, unique per tenant. It is the phone's own id
  for the photograph and the idempotency key of an upload, as
  `inspection.client_uuid` is for a submit (FR-OFF-011's pattern).
- `size_bytes` becomes `NOT NULL`.
- An index on `(tenant_id, reading_id)`.
- `UPDATE` is revoked from the app role, and a `BEFORE UPDATE` trigger
  refuses an update by any role. `'photo'` leaves the suite's UPDATE
  allow-list. The 000017 stamp trigger stays and can no longer fire, as on
  the 000069 tables.
- `upload_state` stays, and a stored row always carries `UPLOADED`
  (Lead's call 5). Its CHECK narrows to that one value.

The storage name is `<tenant id>/<inspection id>/<photograph client
uuid>.jpg`. Every part is a UUID the database holds.

**The table holds its own rules** (Lead's call 18). The app role keeps
INSERT on `app.photo`, and a raw insert as the app role is an input the
system can reach, so the rules cannot live only in the function of D2. A
`BEFORE INSERT` trigger, which binds every role, does three things on every
insert, whoever makes it:

- It sets `storage_key` itself, from the row's `tenant_id`, its reading's
  inspection and its `client_uuid`, whatever the insert supplied. A row can
  therefore never name another tenant's blob, which is what makes "a row
  under RLS is the only way to a blob" true for a raw insert too (rule 1).
- It refuses an insert whose bound actor is not the `user_id` of the
  reading's inspection, or that has no bound actor.
- It holds the per-position limit, serialised on the reading.

The function of D2 adds the lookup and the replay on top and repeats none
of these.

### D2. Writing a row: `app.record_photo`

One invoker function is the only way the API inserts a photograph. It takes
the inspection's `client_uuid`, the vehicle, the position, the photograph's
`client_uuid`, `captured_at` and the size in bytes, and returns the
photograph's id, its storage name and whether it created the row.

- **The reading.** It finds the reading by the inspection's `client_uuid`,
  the vehicle and the position, under RLS. No reading, no row: the API
  answers 404.
- **The uploader.** The bound actor must be the inspection's `user_id`. A
  photograph belongs to the capture it was taken on, and the driver's scope
  may have changed since. The function looks only among the actor's own
  inspections, so anyone else gets the same 404 as an unknown inspection and
  the route is no oracle for inspections. D1's trigger holds the same rule
  for a raw insert.
- **A replay.** A row with this `client_uuid` already on this reading
  returns that row, created false, and writes nothing. The same
  `client_uuid` on a different reading is refused as a conflict.
*Lead's ruling at the plan, 7 Dec 2026, after the owner's approval (U272):
the limit below is held by a constraint, not by the advisory lock this
bullet names. The trigger numbers each photograph of a reading (a `slot`
column, one more than the photographs the reading has) and refuses a slot
past the limit, and `UNIQUE (tenant_id, reading_id, slot)` makes two
inserts at one slot collide at any isolation level. `docs/lessons.md:88-96`
says a rule about more than one row goes in the table and never in a lock
inside a function, which does not hold above READ COMMITTED. `slot` is a
mechanism, not a key attribute, so the SRS row for §5.1 does not name it.*

- **The limit.** The reading may carry at most `photo_max_per_position`
  photographs, read from the configuration in force now. One more is refused
  with a new TY code, raised by D1's trigger. Two uploads for one reading at
  the limit's edge must not both pass: the trigger serialises on the reading
  (an advisory transaction lock, since the app role holds no UPDATE on
  readings to lock the row with).
- **A voided inspection** still accepts its photographs. The phone has to be
  able to drain, and the office's view of a voided inspection is unchanged.
- `captured_at` must be a finite instant. It is the phone's clock and is
  shown as such.

`app.v_reading_photo`, `security_invoker`, gives each photograph's id,
reading, inspection, vehicle, position, `captured_at`, `size_bytes` and
`created_at`. It is what every read goes through. It does not expose
`storage_key`; the one read that needs the name selects it from the table.

### D3. The blob store

A Go interface with `Put(ctx, name, bytes) (alreadyThere bool, size, err)`
and `Get(ctx, name) (stream, size, err)`, passed to the handlers as a
functional option of `httpapi.New`, as the actor resolver is.

- **Azure.** Block blob `Upload` with an `If-None-Match: *` access
  condition, so a write fails if the name exists and versioning never stacks
  a second version. Microsoft's documents disagree on whether that failure
  is 412 `ConditionNotMet` or 409 `BlobAlreadyExists`, so both mean "already
  there". On "already there" the store reads the blob's length and reports
  it. Downloads use `DownloadStream`. The credential is
  `ManagedIdentityCredential` with the identity's client id, never
  `DefaultAzureCredential`.
- **Directory.** Files under one root, create-only by `O_EXCL`. Built only
  under the `devheader` tag, so a production binary cannot be pointed at a
  disk.
- **Configuration.** `PHOTO_STORE_URL` names the container
  (`https://<account>.blob.core.windows.net/photos`), with `AZURE_CLIENT_ID`
  for the identity. Under `devheader`, `PHOTO_STORE_DIR` names the root, and
  when neither is set the API uses a directory under the OS temp path so
  `make api-run`, the Go tests and the browser tests need no new setting. A
  production build with no `PHOTO_STORE_URL`, or a malformed one, stops at
  startup, as a missing `DATABASE_URL` does.

### D4. The upload route

`PUT /api/inspections/{clientUuid}/photos/{photoUuid}`, with `vehicleId`,
`positionId` and `capturedAt` in the query and the JPEG as the body. It is
gated on `CaptureInspection`. It is the API's first `PUT`, so the CORS
allow-list (`api/internal/httpapi/cors.go:13`), which names GET, POST and
PATCH, gains it.

1. Read the whole body under `http.MaxBytesReader` at 1 MiB and under a read
   deadline set with `http.ResponseController`, before any transaction
   opens. Over the cap is refused; so is an empty body.
2. Check the bytes are a JPEG by their leading bytes, never by the
   `Content-Type` the client sent.
3. In one actor transaction: call `app.record_photo`. If it created the row,
   `Put` the bytes under the returned name, bounded by its own short
   timeout. If the store says "already there" with a different length than
   this body, refuse as a conflict and roll back. Commit.
4. Answer 201 when the row was created and 200 on a replay, with the
   photograph's id. The phone treats them alike.

*Lead's ruling at the red team, 7 Dec 2026: step 3 holds a database
connection while the store is written, and the pool is seven a replica
(`api/internal/store/store.go:30`), so a slow store could starve the
submit. Three bounds keep it from that. At most three uploads a replica are
inside step 3 at once, and one that finds no place is answered 503 before
any transaction opens. The store write is bounded at 10 seconds. The SDK's
own retries are off, since the phone is the retry. A test pins that a full
set of uploads does not hold up a submit (Goal 1, FR-OFF-018).*

A store failure rolls the row back and answers 503, which the phone retries.
The refusals (no such reading, conflict, over the limit, too large, not a
JPEG) each get a code in `refusal_codes.json`, a status in `refusal.go` and
a row in `docs/architecture.md`'s table, under that catalogue's own tests.
The route takes a rate limit of its own in the submit's style, set so that a
26-position combination at the mandatory setting, two photographs a
position, drains without meeting it.

### D5. The read route and the lists

`GET /api/photos/{photoId}` is gated on `ViewFleet` and narrowed by
`unitScope` on the reading's vehicle, as the inspection reads are. It
resolves the row in a transaction, closes the transaction, then streams the
blob with `Content-Type: image/jpeg`, its length, `X-Content-Type-Options:
nosniff` and `Cache-Control: private, no-store`. Another tenant's
photograph, one outside the actor's units and an unknown id are the same
404. A row whose blob the store cannot find is a 500 that is logged with the
photograph's id, never a 404, since it means evidence is missing.

Two existing reads gain a `photos` list of `{id, capturedAt, sizeBytes}`,
never bytes:

- **The inspection read** (`inspection_reads.go`), per reading.
- **The exception read** (`GET /api/exceptions/{id}`): the photographs on
  the readings at the record's vehicle and its position code or codes, from
  the inspection that raised it and, where a later inspection saw the
  condition again, from that one as well, each with its inspection's time
  (Lead's call 3). A record with no position has an empty list.

### D6. Tenant settings

Four keys join `CONFIG_DEFAULTS` (`db/seeds/seed_policy.py`), each with a
domain check in provisioning, and 000070 writes each existing tenant's first
row at `-infinity`:

| Key | Default | Meaning |
| --- | --- | --- |
| `photo_requirement` | `"optional"` | `optional`, `on_exception` or `mandatory` (FR-CFG-020, U270) |
| `photo_max_per_position` | `2` | the most photographs one reading may carry (NFR-CST-006, Lead's call 4) |
| `photo_max_dimension_px` | `1600` | the longest edge after compression (FR-OFF-017) |
| `photo_jpeg_quality_pct` | `70` | JPEG quality, 1 to 100 (FR-OFF-017) |

The capture context (`GET /api/capture/vehicles/{id}`) carries all four in
`CaptureConfig`, with the defaults for a tenant that lacks a key, as
`captureSpares` is handled. A value the phone does not know reads as
`optional`. `GET /api/fleet-settings` and its page show the requirement and
the limit, read-only, beside the thresholds.

Nothing in this PR acts on `photo_requirement`. It is stored, served and
shown; the photo step that obeys it is row 16's.

### D7. The phone: the photograph store

A new module, `web/src/capture/photoQueue.ts`, joins the files allowed to
open Dexie. Database version 3 adds a `photos` table keyed by the
photograph's `client_uuid` and indexed by the inspection's `clientUuid` and
by state. A row holds the compressed bytes as an `ArrayBuffer`, the vehicle
and position, `capturedAt`, the size, the driver's stamp as the draft
carries it, and the queue fields the outbox uses (state, attempts, next
attempt, last status and code).

**Compression** (`web/src/capture/photoCompress.ts`) turns a picked file
into a JPEG whose longest edge and quality come from `CaptureConfig`,
honouring the image's EXIF orientation. It re-encodes at a lower quality
when the result would pass the server's cap and gives up with a typed
failure if it still would. A canvas holds only pixels, so the phone's
location and other EXIF data do not survive into what is stored or sent; a
browser test pins that.

**Adding.** `addPhoto(file, vehicleId, positionId)` belongs to the open
draft. It refuses with a typed result, never a throw, when the position
already holds the limit, when the file is not an image the browser can
decode, or when there is not room (FR-OFF-008, below). It asks the browser
once for persistent storage where `navigator.storage.persist` exists, and
ignores the answer.

**States.** `held` while its inspection is still a draft or in the outbox;
`queued` once the API has acknowledged the inspection; `sending`; `failed`
for a refusal no retry can change. There is no "sent" row: an acknowledged
photograph is deleted from the phone.

**Moving with the inspection, each in one Dexie transaction with the change
that causes it.** Discarding a draft deletes its photographs. Queueing a
draft leaves `held` the photographs on positions its payload carries, and
deletes those on a position the payload drops (an incomplete position has
no reading, `outbox.ts:155-158`, so its photograph has nothing on the server
to attach to; Lead's call 19). The outbox's delete on acknowledgement
(`outbox.ts:268-269`) flips that inspection's photographs to `queued`.
Removing a refused inspection from the phone deletes its photographs.

**Sending.** `flushPhotos` runs after `flushOutbox` on each of its
triggers, one photograph at a time, oldest first, under the same
sender check (`mayCarry`), backoff and in-flight guard as the outbox. The
request is `uploadPhoto` in `web/src/api/photos.ts`, with a deadline of its
own (120 seconds) passed through the client, which today cannot take one.
A 2xx deletes the row. A 401, a 5xx, a timeout or a network failure retries.
The photograph queue classifies its own refusals and does not reuse the
outbox's `classify`, which retries a 404. It marks a photograph `failed`
only on a response that carries one of this route's own refusal codes (no
such reading, conflict, over the limit, too large, not a JPEG). A 404 or
405 without one is an API revision that does not have the route yet, as
during a release, and retries.

*Lead's ruling at the red team, 7 Dec 2026: a 400, a 403 and a 422 also
mark a photograph `failed`, whatever code they carry, except the two 403s
the outbox already retries (`tenant_inactive`, `not_provisioned`). The
outbox holds them permanent because waiting gains nothing
(`web/src/capture/outbox.ts:89-110`), and a photograph that retried one
for good would have no Remove while sign-out is refused (U270). A 404, a
405 and a 409 without one of the route's codes still retry. Sync now does
not send a `failed` photograph again; Remove is its way out.*

**Room** (FR-OFF-008). `photoRoom(bytes)` answers from
`navigator.storage.estimate` where it exists and says "enough" where it
does not, leaving a failed write to report itself. Row 16's notice calls it.

**What the driver sees in this PR.** Nothing new, unless a photograph is
held, which no screen can yet cause:

- The outbox indicator renders when only photographs are held, counts them
  in words beside the inspections ("2 photos waiting to send"), and "Sync
  now" sends them. A `failed` photograph gets its own line ("1 photo could
  not be sent") with the same confirmed Remove a refused inspection has, so
  the sign-out rule below can always be satisfied.
- Sign-out is refused while any photograph is held, in any state, and the
  refusal says photographs are still on the phone (U270, PD-S3). The
  held-work readers (`readHeldWork`, `heldCount`, `heldStamps`) count
  photographs, so the install hint and the undo of another driver's sign-in
  (U104) treat them as they treat an inspection.

The copy above is a proposal in the house style; row 16 owns the final
words with the rest of the photo copy.

### D8. The office

`web/src/api/photos.ts` gains `fetchPhoto(id)`, which returns a `Blob`
through the client's new non-JSON read. A data hook turns it into an object
URL for the life of the component and revokes it after.

- **The exception's page** gets a Photographs card when its list is not
  empty, showing them with `PhotoGallery`, each captioned with its
  inspection's time in the tenant's timezone.
- **The inspection's page** shows, on each reading that has any, how many
  photographs it carries, and loads and shows them when the manager opens
  them. A combination at the mandatory setting could carry 50 photographs
  of about 400 KB, so the page never fetches them all on arrival.

The web CSP gains `img-src 'self' blob:`, and the production browser check
gains a case that an image from a `blob:` URL renders with no violation.

### D9. Infrastructure and release

- `infra/platform.bicep`: a role assignment of Storage Blob Data Contributor
  to `id-tyre-api-<env>`, scoped to the `photos` container, and the comment
  above the container rewritten for ADR-0026. Microsoft names this role as
  the least privileged built-in one for writing a blob. It also allows
  delete, which no code path calls and which versioning and delete
  retention cover.
- `infra/app.bicep`: `PHOTO_STORE_URL` and `AZURE_CLIENT_ID` for the API.
- `scripts/deploy-roles.sh` and its test: a third expected row, the role's
  name, and a missing-row notice that fits a storage role.
- **A startup probe.** When it starts with the Azure store, the API asks for
  the properties of a blob name that cannot exist and logs one line: the
  store answered (a 404 means the endpoint, the identity and the role all
  work) or the store refused, with the status. It never stops startup. This
  is goal 7: the release step reads that line from the new revision's log.
- `docs/runbooks/environment-release.md`: the role check expects three
  rows; a step for the owner to apply `platform.bicep` for the role before
  the release that carries this PR; and the log line to read after it.

*Lead's ruling at the red team, 7 Dec 2026: the order below is reversed.
The role is applied after this PR's deploy on each environment, not before
it. Every deploy runs `scripts/deploy-roles.sh`, and the script on
`develop` today refuses a deploy when the API's identity holds a row
outside its two (`scripts/deploy-roles.sh:208`,
`docs/runbooks/environment-release.md:225-234`), so a role applied early
would fail any deploy that ran before this PR's. The order is: merge;
migrate to 000070; deploy (the new script notes the missing row and
passes); apply `platform.bicep`; restart the revision; read the probe
line. Production takes the same order at its promotion.*

Order for staging: apply `platform.bicep`; merge; migrate to 000070; deploy;
read the probe line. If the role is missing when the code arrives, uploads
answer 503 and phones keep their photographs, and nothing queues one before
row 16 in any case. Production takes the same steps at its next promotion.

### D10. Documents that change with the code

`docs/architecture.md` (the photo paragraph, the refusal table, the route
list), `web/CLAUDE.md` (the network section's photo bullet, the Dexie line),
`db/CLAUDE.md` (the written-once tables), the release runbook (D9),
`api/CLAUDE.md` if it lists environment settings, and the stale comment at
`scripts/deploy-roles.sh:69-70`. ADR-0026 is an accepted record and is not
edited; this spec answers the questions it left to "the spec".

## SRS changes this spec asks for

Approved as U271, prepared for the owner's Cowork agent in
`docs/HANDOFF_srs_errata_TYRE-152_2026-12-07.md`:

1. IR-SW-003 takes NFR-SEC-009's amended wording.
2. IR-HW-004: a photograph is held until the API acknowledges it.
3. §2.3's v1.4 note takes NFR-PRV-006's amended list.
4. DR-011's insert-only list gains `photo`.

One more row is new with this spec and is approved with it, or dropped:

5. §5.1 `photo`: the key attributes gain `client_uuid`, and `upload_state`
   is always `UPLOADED` on a stored row, the states before that being the
   phone's (ADR-0026).

Not changed: NFR-CST-006 is read as written (Lead's call 4).

## How we will know it worked

**Database suite** (`db/tests/004_tests.sql`, a new section, and
`005_privileged.sql` where a probe needs staging as `postgres`):

- Photographs planted for two tenants: each tenant reads only its own
  through the table and through `v_reading_photo`, and an insert naming the
  other tenant is refused, so the isolation sweep stops being vacuous here.
- `app.record_photo`: creates a row with the expected name; a replay returns
  the same row and writes nothing; the same `client_uuid` on another reading
  is refused; a caller who is not the inspection's `user_id` gets no row;
  one past the limit is refused with the new code, and a tenant whose limit
  is 1 is held to 1; a voided inspection accepts one; a photograph inserts
  in a later transaction than its inspection (the TY020 seal does not reach
  it).
- A raw insert as the app role, outside the function: one that supplies
  another tenant's storage name is stored under its own tenant's name; one
  with `PENDING` or `FAILED` is refused; one by an actor who did not capture
  the inspection, or with no actor bound, is refused; one past the limit is
  refused.
- An UPDATE of a photograph is refused for the app role and, after `SET
  LOCAL ROLE`, for `app_job` and `app_writer`; DELETE is still refused; the
  allow-list check passes without `photo`.
- The four keys exist for every fixture tenant at `-infinity`.
- The Appendix E and Appendix J pins are unchanged.

**API tests**, with an in-memory store:

- Upload: 201 then 200 on replay with one blob written; another tenant's
  inspection, an unknown one, another driver's and a manager without
  capture each refused as designed; over the limit; over the cap; an empty
  body; bytes that are not a JPEG; a `Put` failure answers 503 and leaves no
  row; a blob already there with no row (the failed commit) completes on
  retry; already there with a different length is a conflict.
- Read: the bytes and headers; another tenant's id, an out-of-scope unit and
  an unknown id are the same 404 (`*CrossTenantIsInvisible`, the house
  pattern); a driver is refused; a row with no blob is a logged 500.
- The inspection and exception reads carry their lists, and the exception's
  covers both inspections.
- The Azure store against a fake HTTP server: the upload carries
  `If-None-Match: *`; a 412 and a 409 both read as "already there"; a
  download streams.

**Web unit tests** (vitest, fake-indexeddb, a stubbed `fetch`): the version
3 upgrade keeps a version 2 draft and outbox; each transition in D7 is one
transaction; a photograph never sends while its inspection is unacknowledged
or under another driver's session; queueing a draft deletes a photograph on
a position the payload drops and keeps the rest; a 2xx deletes it and
nothing else does; retries back off; a refusal with one of the route's codes
marks it failed and Remove deletes it, and a bare 404 retries; the held
counts, the sign-out refusal and the indicator's lines.

**Browser tests:** compression on the android and ios projects (a fixture
JPEG with EXIF location and a rotated orientation comes out upright, inside
the configured edge, under the cap, with no EXIF segment); an upload through
the API into Sandbox Fleet and the photograph shown on that inspection's
page and, where the fixture gives one, an exception's page; the production
check's `blob:` image case.

**The gate:** `make check` green, and the capture bundle inside its ceilings
with the growth named in the PR.

**After the merge, on staging:** `deploy-roles.sh` reports three rows and
the new revision's log carries the probe's "answered" line.

## Lead's calls

Each is an engineering question settled from primary documentation, the
code or proven practice.

1. **The owed photograph is recorded with the photo step, in row 16, not
   here.** ADR-0026 says the submit records it. Nothing can owe one until
   the step exists, the client would send a constant until then, and the
   record needs a new version of `app.submit_inspection` (`000060:815`,
   about 500 lines), and row 16's lane already includes the database
   (`docs/implementation-order.md`, row 16). U147 B3's list for this PR is
   the Dexie table, compression, the upload queue, the API, the
   configuration and the office's read.
2. **Row first, blob in the transaction, create-only, deterministic name**
   (Approaches). ADR-0026 names both properties: "a row exists only once its
   blob does" and "unless a retry lands on the same name"
   (`docs/adr/0026-photos-move-through-the-api.md:76-77, :84-85`). The
   condition is `If-None-Match: *`
   (https://learn.microsoft.com/rest/api/storageservices/specifying-conditional-headers-for-blob-service-operations),
   set through `blob.ModifiedAccessConditions.IfNoneMatch` with
   `azcore.ETagAny`
   (https://pkg.go.dev/github.com/Azure/azure-sdk-for-go/sdk/storage/azblob/blockblob).
   That page lists 412 for the failure, the error-code page lists 409
   `BlobAlreadyExists`
   (https://learn.microsoft.com/en-us/rest/api/storageservices/blob-service-error-codes),
   and Microsoft's Python SDK catches the first and renames it the second,
   so both are handled with `bloberror.HasCode`.
3. **The exception's photographs come from the raising inspection and the
   latest one that saw the condition.** The owner's answer named the raising
   inspection. A condition that persists updates its record at each later
   inspection (`app.v_exception_record` carries both `raised_inspection_id`
   and `inspection_id`, `000068:654-675`), and the newest evidence is what a
   controller acting on it today needs. It is a superset of the answer, and
   is named in the approval message.
4. **NFR-CST-006 is one limit per position, default two.** The row speaks of
   a limit "per inspection" that defaults to a figure "per position". A
   per-position limit satisfies both readings and is what `PhotoCapture`'s
   `max` already models (`web/src/ui/PhotoCapture.tsx`). It is held by the
   server, in the function that writes the row, as ADR-0026 says.
5. **`upload_state` stays and always reads `UPLOADED`.** Dropping the column
   would be a wider SRS change to §5.1 than U271 approved for no gain; row 5
   above records what it now means.
6. **Whoever captured the inspection may upload its photographs, nobody
   else.** `inspection.user_id` (`000001:323`). The capture checks in
   `capture.go` judge a submit's payload against today's trips and tasks,
   and a photograph can arrive days after its trip ended.
7. **An interface and a fake, not Azurite.** Azurite needs HTTPS and a
   certificate for bearer tokens and "will NOT check token signature and
   permission"
   (https://github.com/Azure/Azurite/blob/main/README.md), and Microsoft
   notes its error messages can differ from the service's
   (https://learn.microsoft.com/en-us/azure/storage/common/storage-use-azurite).
   Go CDK, the established Go blob abstraction, tests its Azure driver
   against a local test server and replayed HTTP, not Azurite
   (https://github.com/google/go-cloud/blob/master/blob/azureblob/azureblob_test.go).
   The live proof is D9's probe.
8. **`ManagedIdentityCredential` with the client id.** Microsoft's Go
   guidance for apps hosted in Azure: use it in production because a
   specific credential "prevents other available credentials from being
   picked up unexpectedly", and pass a user-assigned identity's client id in
   its options
   (https://learn.microsoft.com/en-us/azure/developer/go/sdk/authentication/authentication-azure-hosted-apps).
9. **Storage Blob Data Contributor on the container.** A role may be scoped
   to one container
   (https://learn.microsoft.com/en-us/azure/storage/blobs/authorize-access-azure-active-directory),
   and Put Blob's page names this role as the least privileged built-in one
   (https://learn.microsoft.com/en-us/rest/api/storageservices/put-blob). A
   write-without-delete role would be a custom role to keep current, for one
   engineer, against a risk versioning and delete retention already cover
   (`infra/platform.bicep:128-136`).
10. **SDK versions.** `azblob` v1.8.4 and `azidentity` v1.15.0 are the
    stable releases on 7 Dec 2026, both needing Go 1.25 or later; `api/go.mod`
    is on 1.27. The builder takes the latest stable of each, never a beta.
11. **The body cap is 1 MiB and the limits are constants.**
    `http.MaxBytesReader` (Go 1.19) and `ResponseController.SetReadDeadline`
    (Go 1.20, https://go.dev/doc/go1.20) are the documented per-route
    tools. §5.4 sizes a photograph at about 400 KB and AS-009 under 500 KB,
    so 1 MiB is twice the expected size and equals the submit's cap. The
    server read deadline is 150 seconds and the phone's 120: 400 KB on a
    weak 3G uplink of about 50 kbit/s is a little over a minute.
12. **Bytes, not a `Blob`, in IndexedDB.** WebKit bug 319985 (2026): a
    request body built from a file restored from IndexedDB was sent empty,
    with the documented workaround of rebuilding it from an `ArrayBuffer`
    (https://bugs.webkit.org/show_bug.cgi?id=319985); earlier, bug 188438
    and Dexie's own Safari notes
    (https://github.com/dexie/Dexie.js/issues/1305). The server also refuses
    an empty body, so that fault could never be acknowledged as a
    photograph.
13. **Compression by canvas, defaults 1600 px and 70%.** `createImageBitmap`
    resizes and applies EXIF orientation
    (https://developer.mozilla.org/en-US/docs/Web/API/Window/createImageBitmap)
    and `HTMLCanvasElement.toBlob` encodes JPEG at a quality on every
    browser the app supports
    (https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/toBlob).
    The HTML standard serialises a canvas from its pixels only
    (https://html.spec.whatwg.org/multipage/canvas.html), which is why EXIF
    does not survive; no primary source says so in those words, so the
    browser test pins it. The two defaults are starting figures a tenant can
    change, checked by that test against the cap, not measured on BAC's
    phones.
14. **`persist()` is asked for and never relied on.** WebKit removes a
    site's script-written storage after seven days of Safari use without a
    visit, grants persistence by its own heuristics, and counts a Home
    Screen app apart
    (https://webkit.org/blog/10218/full-third-party-cookie-blocking-and-more/,
    https://webkit.org/blog/14403/updates-to-storage-policy/). The outbox
    already lives with this, and FR-OFF-020's two-day warning is its answer.
    `estimate()` is missing before iOS 17, so its absence reads as "enough
    room".
15. **`Cache-Control: private, no-store` on a photograph.** It is evidence
    behind a bearer token and may be opened on a shared office computer;
    NFR-CST-007's cache is deferred. A page shows a photograph it has
    already fetched from its own memory.
16. **The directory store is compiled only under `devheader`.** That tag
    already marks the builds that trust dev headers (`api/CLAUDE.md:71`), and
    `scripts/check-dist-dev-strings.mjs` is the web's version of the same
    idea: a production artefact cannot be configured into a development
    behaviour.
17. **The photograph lines in the outbox indicator ship now.** U270 refuses
    sign-out while a photograph is held, and a refusal with no visible cause
    and no Remove for one the server will never take would strand a driver,
    which is why the inspection's refusal names its fix (U108).
18. **The table holds the name, the uploader and the limit, by a trigger.**
    From the builder check. A bug here includes "a raw call as the app role"
    (`docs/how-work-runs.md`, Which bugs a branch fixes), the app role keeps
    INSERT on `app.photo` (`000001:575`), and the read route streams
    whatever name the row carries, so a name a caller could choose would be
    a cross-tenant read. A trigger binds every role where a function binds
    only its callers, which is how 000069 holds its tables
    (`000069:24-76`). No definer function is needed for it.
19. **A photograph on a position with no reading is dropped when the draft
    is queued, and only the route's own codes end a retry.** From the
    builder check. `app.photo.reading_id` is NOT NULL (§5.1 attaches a
    photograph to a reading only), and the payload carries completed
    positions only (`web/src/capture/outbox.ts:155-158`). Left `held`, such
    a photograph would meet a 404 on every attempt, the outbox's `classify`
    retries a 404 (`outbox.ts:89-110`), and U270's sign-out rule would then
    hold the driver for good. A bare 404 still retries, because a phone on a
    new web build can meet an API revision without the route.

## Left to the builder

- The TY code or codes, their statuses and wording, within the catalogue's
  rules; whether the written-once trigger reuses TY023's function shape.
- The exact SQL of `app.record_photo` and the lock that serialises the
  limit.
- The fake HTTP server for the Azure store's tests and the in-memory store.
- The rate limit's figures, inside D4's constraint.
- One decode path for compression that passes the browser test on both
  device projects, and the step-down in quality.
- How the client takes a non-JSON body, a non-JSON response and a
  per-request deadline without changing what the existing callers get.
- The data hook's cache settings and when object URLs are revoked.
- Where on each office page the photographs sit, on Tread's components, and
  the Dexie table's exact indexes.
- How the browser test gets a photograph into Sandbox Fleet.
- The probe's blob name and log wording.

## What row 16 inherits

Not this PR's work, recorded so the capture slice starts from it:

- `PhotoCapture` is on eslint's manager-only list
  (`web/eslint.config.js:297-309`), and the bundle check fails a capture
  module reached only through a dynamic import
  (`scripts/check-capture-bundle.mjs:190-199`). The photo step needs the
  component in the entry and a ceiling that allows it.
- `Permissions-Policy` carries `camera=()`. No primary source says whether
  that reaches `<input capture>`, so it needs the device check U147's
  recorded default asks for.
- The FR-INS-041 message still tells every driver to take a photograph
  (`web/src/capture/warnings.ts:106`), whatever the tenant's setting.
- The owed photograph at submit and its line for the office (Lead's call 1).
- Queueing a draft drops a photograph on a position with no reading (Lead's
  call 19). The review screen should say so before Send.
- The Photo button, thumbnails, the storage notice (FR-OFF-008), the final
  copy for the indicator's photograph lines, and any two-day warning for a
  photograph.

## Rejected

- **A signed URL for reads.** ADR-0026's Option B, rejected there.
- **Uploading while the inspection is still a draft.** The reading does not
  exist on the server until the submit, and the row's foreign key is the
  tenant boundary.
- **Multipart form upload.** One file with three small fields is a raw body
  and a query string; multipart adds a parser and a second size to bound.
- **A hash column to compare replays.** A replay writes nothing, and the
  store never overwrites, so there is nothing a hash would protect.
- **A lifecycle policy now.** It is a few lines of Bicep and a decision
  about archived evidence the pilot does not need yet.
