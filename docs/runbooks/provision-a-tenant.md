# Provision a tenant

The owner's procedure for a new fleet (TYRE-374). It takes a platform admin
from an empty provisioning file to an ACTIVE tenant whose first ORG_ADMIN can
be linked through `provision-a-user.md`. A tenant is provisioned from
configuration only, under a fresh id, and a platform admin makes it
ACTIVE by hand once its reference data and configuration are in place, before
its first ORG_ADMIN is linked (TYRE-387, option A). No route or screen creates
a tenant (Appendix H.1), so every step here is an owner action.

Staging holds Sandbox Fleet and the demonstration tenant only. A real fleet,
the pilot's included, is provisioned in production, because every merge deploys
to staging and real people's data stays out of it. The verification suite
(`db/tests/004_tests.sql`) never runs against a deployed environment.

## Before any SQL

- Connect as the database's owning role: `postgres` locally, the Flexible
  Server admin `tyreadmin` in Azure. The app role cannot write `app.tenant`
  (migration 000042).
- Open psql from the folder that holds the generated file. The folder is
  mounted read-only at `/load`. In Azure, run `environment-release.md`
  **Before anything** and **Each release** step 1 first, then:

  ```bash
  pw=$(az keyvault secret show --vault-name $KV -n psql-admin-password --query value -o tsv)
  MSYS_NO_PATHCONV=1 docker run --rm -it -e PGPASSWORD="$pw" -v "$(pwd -W):/load:ro" \
    postgres:16-alpine@sha256:721873c34ceb9f8d8fc265984940dc982404c105f19ad51be9fdc5970a6080ea \
    psql "host=$PG.postgres.database.azure.com dbname=tyre user=tyreadmin sslmode=require"
  unset pw
  ```

  Locally, the same container on the compose network:

  ```bash
  MSYS_NO_PATHCONV=1 docker run --rm -it -e PGPASSWORD=postgres --network tyreplatform_default \
    -v "$(pwd -W):/load:ro" \
    postgres:16-alpine@sha256:721873c34ceb9f8d8fc265984940dc982404c105f19ad51be9fdc5970a6080ea \
    psql "host=tyre-pg dbname=tyre user=postgres"
  ```

  `MSYS_NO_PATHCONV=1` and `pwd -W` are for Git Bash. Without them it
  rewrites the mount and the file never reaches `/load`. If docker answers
  that the input device is not a TTY, put `winpty` in front of `docker`.
- The first statement in psql:

  ```sql
  SELECT current_user, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user;
  ```

  Expect `tyreadmin` in Azure or `postgres` locally. Either bypass value is
  fine: every statement the generator writes names its tenant, and binds it
  before the tenant row, so it is correct whether or not the role bypasses
  RLS.
- Each step says what it expects. Anything else: `ROLLBACK;` and stop,
  before `COMMIT`.
- Nothing here binds an app user, so the rows written carry no
  `created_by`, and the consent rows no `actor_id`.

## 1. Fill in the provisioning file

**Settle two things with the client first:**

- **The policy figures.** The client has confirmed them. They judge all history
  and cannot be back-dated later.
- **The unit types the fleet runs.** Three layouts are unconfirmed: trailer
  3-axle, rigid 4x2 and light vehicle 4x2. If the fleet runs one, check its wheel
  positions with the client before you go on.

Copy `db/seeds/provision_template.json` and fill it in with the policy the
client confirmed against the platform's defaults and the consent records from
the agreement the client signed. For Sandbox Fleet, state
`"platform_owned": true` and leave `consent` out. **The file** below
says what each field takes.

Name it `<subdomain>.tenant.json` and keep it in a folder outside the
repository. The repository ignores that name as a second guard, but the
file carries the client's policy and consent and never belongs there.

Save it as UTF-8. The generator refuses anything else, including the
UTF-16 that PowerShell 5's `>` writes.

## 2. Generate and run

From the repo root, with the folder's path in place of `<folder>`:

```bash
python db/seeds/provision_tenant.py <folder>/<subdomain>.tenant.json <folder>/<subdomain>.tenant.sql
```

Expect the tenant id on the first line, then the file written, then one
count per table. The counts depend on the file. These are the template's, with
its consent filled in:

```
tenant id: 6f0b3c2e-...
wrote <folder>/<subdomain>.tenant.sql
configuration 26
threshold_policy 2
target_pressure 4
axle_configuration 6
position 52
exception_rule 9
display_code_counter 1
depot 1
operating_group 0
tenant_consent 2
```

Note the id and the counts. A refusal starts `refused:`, names the field and
writes nothing: fix the file and run it again. Each run mints a new id, so
the same file run on staging and on production never yields one shared id.

Then in psql:

```sql
\i /load/<subdomain>.tenant.sql
```

It runs as one transaction. It binds the new id, checks a timezone the file
names against Postgres's list, inserts the tenant in PROVISIONING, writes every
row, seeds the platform catalogue, and ends with a count gate that rolls
everything back unless each table holds what the generator wrote. It
commits itself, and `COMMIT` is the last line it prints. If it stops on an
error instead: `ROLLBACK;`. Nothing was written. Fix the file and generate
again, which mints another id.

## 3. Check

```sql
BEGIN;
SELECT set_config('app.tenant_id', '<tenant id>', true);
SELECT id, name, state FROM app.tenant WHERE id = app.current_tenant_id();
SELECT 'configuration' AS t, count(*) FROM app.configuration WHERE tenant_id = app.current_tenant_id()
UNION ALL SELECT 'threshold_policy', count(*) FROM app.threshold_policy WHERE tenant_id = app.current_tenant_id()
UNION ALL SELECT 'target_pressure', count(*) FROM app.target_pressure WHERE tenant_id = app.current_tenant_id()
UNION ALL SELECT 'axle_configuration', count(*) FROM app.axle_configuration WHERE tenant_id = app.current_tenant_id()
UNION ALL SELECT 'position', count(*) FROM app.position WHERE tenant_id = app.current_tenant_id()
UNION ALL SELECT 'exception_rule', count(*) FROM app.exception_rule WHERE tenant_id = app.current_tenant_id()
UNION ALL SELECT 'display_code_counter', count(*) FROM app.display_code_counter WHERE tenant_id = app.current_tenant_id()
UNION ALL SELECT 'depot', count(*) FROM app.depot WHERE tenant_id = app.current_tenant_id()
UNION ALL SELECT 'operating_group', count(*) FROM app.operating_group WHERE tenant_id = app.current_tenant_id()
UNION ALL SELECT 'tenant_consent', count(*) FROM app.tenant_consent WHERE tenant_id = app.current_tenant_id();
ROLLBACK;
```

Expect one tenant row with the fleet's name and the state `PROVISIONING`,
and every count equal to step 2's printout. The check only reads, so it
ends in `ROLLBACK;` either way. Anything else: stop.

## 4. Load the tenant's catalogue file, if it has one

`provision-a-tenant-catalogue.md` steps 1 and 3. Its step 2 is already done:
step 2 above seeded the platform catalogue, and running it again inserts 0.
Load the file before step 5 and before any tyre, because a size's casing
estimate may be dated back only while the tenant holds no tyre of that size.

## 5. Activate

In one transaction:

```sql
BEGIN;
SELECT set_config('app.tenant_id', '<tenant id>', true);
SELECT id, name, state FROM app.tenant WHERE id = app.current_tenant_id();
```

Expect one row with the fleet's name and the state `PROVISIONING`. Then:

```sql
UPDATE app.tenant
   SET state = 'ACTIVE',
       history_horizon = app.tenant_today(timezone)
 WHERE id = app.current_tenant_id() AND state = 'PROVISIONING'
RETURNING id, name, state, history_horizon;
```

Expect one row, `ACTIVE`, with `history_horizon` today's date where the
fleet is (rule 6, FR-TEN-021). Live capture cannot start before then,
because sign-in is refused until the tenant is ACTIVE, and a later import of
the fleet's history loads behind it. Once any history is imported, the
horizon cannot move (`TY039`, `import-odometer-history.md`). Then `COMMIT;`. Zero rows means the
tenant was not in PROVISIONING: `ROLLBACK;` and stop. This is the step
`provision-a-user.md` step 1 cites.

## 6. Record

Add the tenant id and name to the tenant list on Confluence page 10682399,
for that environment. Every user's `platformTenantId` needs the id, and so
does every later import.

## Record or withdraw consent

The tech team records consent at onboarding, from the agreement the client
signed, and again whenever the contract records a change.
Provisioning writes the file's records itself; this is for any record
after that. A withdrawal is a new record with `false`. The ledger is never
edited: a trigger refuses an `UPDATE` from every role, this one included,
and another refuses a row dated after `now()` from every role (000062).

Connect as **Before any SQL** says, then:

```sql
BEGIN;
SELECT set_config('app.tenant_id', '<tenant id>', true);
SELECT id, name FROM app.tenant WHERE id = app.current_tenant_id();
```

Expect one row with the fleet's name. Then:

```sql
SELECT app.record_consent('<PURPOSE>', <true|false>, '<notice version>',
  p_given_on => '<YYYY-MM-DD>');
SELECT purpose_code, granted, notice_version, occurred_at
  FROM app.v_tenant_consent_current
 WHERE tenant_id = app.current_tenant_id();
```

The purpose is `SERVICE_DELIVERY` or `ANONYMISED_BENCHMARKING`. The date is
the agreement's, a day in the fleet's own calendar, recorded as that day's
first instant in the fleet's timezone whatever the session's TimeZone. A
date after today is refused, and so is one not after the purpose's latest
record: a second change on the same day is recorded without the
date, as `now()`. The read names the tenant because the admin
role may bypass RLS. Expect the purpose with the state just recorded, then
`COMMIT;`.

Locally, `make record-consent T=<tenant id> P=<PURPOSE> G=<true|false>
N="<notice version>" ON=<YYYY-MM-DD>` does the same.

## 7. First ORG_ADMIN

`provision-a-user.md`, from step 1.

## The file

One JSON object. `name` and `subdomain` are required, `depots` needs one
entry, and a client's file needs a consent record. Everything else is
optional. `db/seeds/provision_template.json` shows every field with the
platform's defaults.

```json
{
  "name": "Example Fleet",
  "subdomain": "example",
  "timezone": "Africa/Johannesburg",
  "display_code_policy": "GENERATED",
  "display_code_prefix": "EXF",
  "depots": [{"name": "Main depot", "type": "DEPOT", "address": "1 Example Road"}],
  "operating_groups": [{"name": "Long haul"}],
  "policy": {
    "configuration": {"reading_staleness_days": 21},
    "threshold_policy": {"FLEET": {"retread_threshold_mm": 4.0, "warning_threshold_mm": 6.0}},
    "target_pressure": {"STEER": {"target_kpa": 800}}
  },
  "consent": [{"purpose": "SERVICE_DELIVERY", "granted": true, "notice_version": "<the notice the client signed>"}]
}
```

- **Identity.** `name` is text with no space at either end. `subdomain` is
  lower-case letters, digits and inner hyphens, at most 63 characters,
  unique across tenants. Left out, the others take the schema's defaults:
  `timezone` `Africa/Johannesburg` (an IANA zone name, checked against
  Postgres's list inside the transaction), `locale` `en-ZA`, `currency`
  `ZAR` (three capitals), `pressure_unit` `KPA`, `distance_unit` `KM`,
  `display_code_policy` `FREE`. `KPA` and `KM` are the only units until
  conversion is built: the generator refuses `PSI`, `BAR` and `MI`, and so
  does the database (FR-CFG-021, TYRE-283).
- **Display codes.** `GENERATED` needs `display_code_prefix`, 2 to 8
  capital letters or digits, and gets a counter starting at 1. `FREE`
  takes no prefix and gets no counter.
- **Depots.** At least one, since no route creates one and a tenant
  without one cannot home a unit or scope a driver. Each has a `name`,
  unique within the file, an optional `type` (`DEPOT`, the default,
  `STORE`, `RETREADER` or `BREAKDOWN_SUPPLIER`) and an optional `address`.
- **Operating groups.** Optional. Each has a `name`, unique within the
  file. Left out or empty, the tenant has none and the unit form shows no
  group field (FR-VEH-040). Nothing in the app creates, renames or retires
  a group: a later one is added as "Add an operating group to a
  tenant that exists" says.
- **Policy.** Three optional sections. A value given replaces the
  platform's default as the tenant's baseline row, dated `-infinity` like
  every other baseline row, so it is in force at any date a later import
  can carry (SRS §5.1 errata E1). It is not a second, later row. A section
  or key left out takes the default (`db/seeds/seed_policy.py`).
- **Threshold policy.** Scopes are `FLEET` and the axle classes `STEER`,
  `DRIVE`, `TRAILER`, `TAG` and `SPARE`. Fields: `retread_threshold_mm` and
  `warning_threshold_mm`, at most one decimal place; `max_retreads`, a whole
  number; `retreads_permitted`, true or false. The warning figure must be
  above the retread figure, and the database refuses the run otherwise.
  A class row starts from the fleet-wide row with the file's `FLEET`
  figures applied, then the platform's own class default (`STEER` permits
  no retreads, CHG-038), then the file's fields for that class. From then
  on a class row pins every figure for its class: a later fleet-wide row
  never reaches a class that has its own row, so a fleet-wide change needs
  a new row for each such class too. `STEER` always has its own row.
- **Target pressure.** Classes `STEER`, `DRIVE`, `TRAILER` and `TAG`, never
  `SPARE`, whose pressure is unclassifiable (FR-CFG-013, errata E1). Fields:
  `target_kpa`, a whole number from 100 to 1200; `warn_under_pct`,
  `critical_under_pct`, `warn_over_pct` and `critical_over_pct`, at most one
  decimal place, each critical figure above its warning figure and both
  "under" figures below 100.
- **Configuration.** Each key takes the default's type, and the values its
  reader accepts, because a value at `-infinity` governs every date:

  | Key | Accepts |
  |---|---|
  | `tread_reading_count` | 1 or 3; capture refuses any other width |
  | `capture_spares` | true or false |
  | `due_inspection_blocks_trip` | true or false |
  | `width_spread_warn_mm`, `dual_mate_warn_mm`, `axle_divergence_warn_mm` | a number above 0 |
  | `tread_bands` | a list of `[lower, upper]` pairs starting at 0, lower bounds rising, the last upper bound and only the last `null`; every other upper bound is at least its own lower bound and below the next band's lower bound |
  | `removal_reasons` | a list of distinct reasons, text with no space at either end |
  | `removal_reason_labels` | an object from each reason to its words, each text with no space at either end |
  | `damage_types` | a list of distinct damage types, text with no space at either end; the driver sees these words |
  | `reading_staleness_days`, `wear_rate_min_distance_km`, `odometer_max_daily_km`, `odometer_rate_window_days`, `duplicate_inspection_min_hours`, `submitted_at_future_skew_minutes`, `inspection_max_duration_hours`, `wear_rate_alert_multiple`, `forecast_horizon_days`, `inflation_compliance_window_days` | a whole number above 0 |
  | `forecast_band_slack` | a list of `{"min_readings", "slack_pct"}` objects: `min_readings` whole numbers of at least 2, falling strictly to a last of exactly 2, and each `slack_pct` a number above 0 and at most 100, at least the one before it. A tyre's removal range widens by `slack_pct` per cent of its months to the threshold, from the first entry its reading count reaches |
  | `tread_capture_granularity_mm` | 1.0, 0.5 or 0.1 |
  | `photo_requirement` | optional, on_exception or mandatory |
  | `photo_max_per_position` | a whole number above 0 |
  | `photo_max_dimension_px` | a whole number from 1 to 4096 |
  | `photo_jpeg_quality_pct` | a whole number from 1 to 100 |

- **Consent** (OR-LEG-005). A client tenant's file carries the
  consent records from the agreement that client signed, at least one. Each
  has a `purpose` (`SERVICE_DELIVERY` or `ANONYMISED_BENCHMARKING`, each at
  most once; a new purpose is a code change), `granted` true or false, and
  `notice_version`, which names the document the client signed. Copy both from
  the signed agreement. Without it, stop and ask the owner: a consent record
  can never be edited. The template leaves both blank, and the file is refused
  until they are filled in. A platform-owned tenant such as Sandbox Fleet states
  `"platform_owned": true` and carries no consent record, because no client
  signed anything for it.
- **Refused before any SQL is written:** an `id` field (the generator mints
  it), a field the file format does not know, a key written twice in one
  object, `NaN` or `Infinity`, a control character such as a newline in any
  text, a figure with more decimal places than its column holds (the
  database would round it), and a file that is not UTF-8.
- **Running a committed file again** is refused on the tenant id
  (`tenant_pkey`), and generating from the same file again on the subdomain
  (`tenant_subdomain_key`). Nothing is written either way.

## Change a policy figure later

A change to a threshold, a configuration key or a pressure target after
provisioning is a new row. It takes `DEFAULT now()` or a later date, in a
transaction that writes it and nothing else and commits at once.
It is never an `UPDATE`: a trigger refuses one from every role, this one
included (`TY035`). It is never dated `-infinity`,
which is a key's first-row date: provisioning writes those, and so does a
migration that ships a new key, as 000067 does for `removal_reason_labels`.
It is never earlier than the transaction that writes it. A later pressure
target for a size outranks the class rows from its date on, and earlier
judgements keep the row that was in force then.

A row typed here skips the provisioning file's value checks.
`configuration` has no CHECK on its value. `threshold_policy` checks only
that each threshold is above 0, the warning above the retread figure and
`max_retreads` 0 or more; `target_pressure` only that `target_kpa` is 100
to 1200, each percentage above 0 and each critical figure above its
warning. Every other rule in "The file" is yours to keep, so read its
Threshold policy and Target pressure bullets and its Configuration table
first.

Connect as **Before any SQL** says, then:

```sql
BEGIN;
SELECT set_config('app.tenant_id', '<tenant id>', true);
INSERT INTO app.configuration (tenant_id, key, value)
VALUES (app.current_tenant_id(), 'reading_staleness_days', '21'::jsonb);
COMMIT;
```

## Add an operating group to a tenant that exists

A tenant provisioned without a group, or one that needs another, gets it
here. Connect as **Before any SQL** says, then:

```sql
BEGIN;
SELECT set_config('app.tenant_id', '<tenant id>', true);
INSERT INTO app.operating_group (tenant_id, name) VALUES (app.current_tenant_id(), '<group name>');
SELECT id, name, active FROM app.operating_group WHERE tenant_id = app.current_tenant_id() ORDER BY name;
COMMIT;
```

Expect the new name, active, beside the tenant's others. A name the
tenant already has is refused (`operating_group_tenant_id_name_key`) and
nothing is written. A group is retired by setting `active` to false, never
deleted (DR-014). A unit keeps a retired group, shown as "(inactive)" on
its form, until someone clears it.

## Load or reset the demonstration tenant (staging only)

The fixture's Appendix E and J data under the name Demonstration Fleet, with
every number kept and every string that names BAC or its vehicles replaced
(OR-TRN-003). Never on production: it holds specification data under
the fixture's ids. Anyone with a demo sign-in tries what is built there, and
typing into it is fine.

**What it loads.** Every row is dated from the day it loads, so the latest
sheet is two days old. It adds:

- the Demo Tyre Store and Demo Retreaders depots;
- HORSE and LINK6 in Long haul, LINK12 in Regional;
- a 7-day schedule per unit, with an open task: the horse's due today,
  LINK6's three days overdue, LINK12's due in four days;
- the exception records;
- the three demo sign-ins, with Demo Driver on the horse.

It is its own reset. Run on a database that already holds Demonstration
Fleet, it removes that tenant's rows, with everything typed into it and
every user invited in the app, and loads a fresh one, in one transaction.
Reset it whenever it has gone stale or been typed into. Photographs taken in
a tryout keep their files in the `photos` container. No row names them after
a reset, so nothing in the app can show them again (ADR-0026).

1. **Generate**, from the repo root:

   ```bash
   cd db/seeds && python gen_seed_demo.py
   ```

2. **The sign-in values.** The load needs each sign-in's Entra object id and
   email, which stay out of the repo. A sign-in with no row to read, on a
   first load or one never linked, takes the object id kept at
   `provision-a-user.md` step 3 and the email its Entra account was created
   with. Before a reset, read the others off the tenant as it stands:

   ```sql
   BEGIN;
   SELECT set_config('app.tenant_id', '11111111-1111-1111-1111-111111111111', true);
   SELECT role, subject, email FROM app.app_user WHERE tenant_id = app.current_tenant_id() AND subject IS NOT NULL ORDER BY role;
   ROLLBACK;
   ```

3. **Load.** Open psql from `db/seeds` as **Before any SQL** says, with the
   six values added after the connection string:

   ```bash
     -v demo_admin_subject=<admin oid> -v demo_admin_email=<admin email> \
     -v demo_driver_subject=<driver oid> -v demo_driver_email=<driver email> \
     -v demo_controller_subject=<controller oid> -v demo_controller_email=<controller email>
   ```

   Then:

   ```sql
   \i /load/demo_tenant.sql
   ```

   It commits itself. A load missing a value, or given one empty, stops
   before it starts and names the six. After any `ERROR`, type `ROLLBACK;` and stop: nothing was
   written, and the tenant as it stood is still there. `tenant_pkey` means
   tenant 1111 on this database is not Demonstration Fleet, so it is the
   wrong database.

4. **Check:**

   ```sql
   BEGIN;
   SELECT set_config('app.tenant_id', '11111111-1111-1111-1111-111111111111', true);
   SELECT name, state, history_horizon FROM app.tenant WHERE id = app.current_tenant_id();
   SELECT display_name, role FROM app.app_user WHERE tenant_id = app.current_tenant_id() AND subject IS NOT NULL ORDER BY role;
   SELECT v.fleet_number, (k.due_at AT TIME ZONE t.timezone)::date AS due_on
     FROM app.inspection_task k JOIN app.vehicle v ON v.id = k.vehicle_id JOIN app.tenant t ON t.id = k.tenant_id
    WHERE k.tenant_id = app.current_tenant_id() AND k.state = 'OPEN' ORDER BY v.fleet_number;
   SELECT count(*) FROM app.exception WHERE tenant_id = app.current_tenant_id() AND state = 'RAISED';
   ROLLBACK;
   ```

   Expect:

   - `Demonstration Fleet`, `ACTIVE`, a horizon of today where the fleet is;
   - Demo Controller, Demo Driver and Demo Admin with their roles;
   - HORSE due today, LINK12 in four days, LINK6 three days ago;
   - `19`.

   Then have each demo sign-in sign in once (`provision-a-user.md` step 6).
   There is no separate link step. It carries no consent record, as a
   platform-owned tenant. Record it on page 10682399 as step 6 does.

## Not covered here

- Vehicles: TYRE-322.
- Receiving and fitting the tyres, by which a controller builds the tyre
  register.
- Importing historical inspections: TYRE-430.
- Users: `provision-a-user.md`.
