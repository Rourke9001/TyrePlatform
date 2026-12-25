# Import a tenant's odometer history

The tech team's procedure for staging and the pilot, from the TYRE-322
design (`docs/superpowers/specs/2026-12-11-odometer-import-and-entry-design.md`).
It loads the odometer readings a tenant's keyed inspection sheets record for
the days before the tenant went live, so capture's pre-fill and odometer
check have a history to work from (FR-IMP-014 as amended, U293). Every row
loads as `IMPORT`, `imported`, with no `created_by`.

The tenant keys each sheet once, into the per-position template TYRE-453
loads its position readings from. This import reads three of its columns,
so the same file serves both loads and no sheet is keyed twice. TYRE-453's
runbook adds the position columns.

## Before any SQL

- Connect as `app_login`, the role the API uses, which does not bypass RLS
  (CLAUDE.md rule 1). Nothing here needs more. In Azure, set `$RG`, `$PG`
  and `$KVAPI` as `environment-release.md` does, and open psql with the Key
  Vault `database-url` from the folder that holds the tenant's file. The
  folder is mounted read-only at `/load`:

  ```bash
  dsn=$(az keyvault secret show --vault-name $KVAPI -n database-url --query value -o tsv)
  MSYS_NO_PATHCONV=1 docker run --rm -it -e DSN="$dsn" -v "$(pwd -W):/load:ro" \
    postgres:16-alpine@sha256:721873c34ceb9f8d8fc265984940dc982404c105f19ad51be9fdc5970a6080ea \
    sh -c 'psql "$DSN"'
  unset dsn
  ```

  `MSYS_NO_PATHCONV=1` and `pwd -W` are for Git Bash. Without them it
  rewrites the mount and the file never reaches `/load`. If docker answers
  that the input device is not a TTY, put `winpty` in front of `docker`.
  The first statement in psql:

  ```sql
  SELECT current_user, rolbypassrls FROM pg_roles WHERE rolname = current_user;
  ```

  Expect `app_login | f`. Anything else: quit, and check `database-url` as
  `environment-release.md` bring-up step 2 does.
- Locally, `make import-odometer T=<tenant id> F=<file>` runs steps 1 and 3
  from a file on your machine and writes nothing. `COMMIT=1` runs step 5
  instead, in the same transaction, and exits non-zero, writing nothing, if
  the file has any problem. Only the value `1` commits.
- Every function reads and writes only the bound tenant's rows, so a step
  is correct whether or not the role bypasses RLS. With no tenant bound, or
  one that does not exist, each refuses before it reads the file.

## 1. Confirm the tenant

The first statement of steps 3 and 5, after binding the tenant:

```sql
SELECT id, name, state, history_horizon FROM app.tenant WHERE id = app.current_tenant_id();
```

Expect one row with the fleet's name and a `history_horizon`, the day it
went live. A wrong tenant id that names another fleet passes every check
below, so the name is what shows the binding is right. No horizon means
the fleet is not activated: activate it first (`provision-a-tenant.md`,
step 5), since the import loads only days before the horizon.

## 2. The file

One CSV file per load, saved as UTF-8 with a header row, then one row per
position per sheet. A sheet that covers a horse and its trailers gives rows
for every position on each unit, each row naming its own unit. The import
reads three columns by their header names, in any order, and ignores every
other column:

- `fleet_number`: the unit's fleet number exactly as the platform holds it.
- `inspection_date`: the sheet's date, written `YYYY-MM-DD`. `03/04/2026`
  is refused, since it reads as two different days by locale.
- `odometer_km`: the odometer the sheet records, whole kilometres, digits
  only, on the rows of the unit it was read from. Blank where the sheet
  records none. A trailer's is ignored, so copying the horse's odometer
  down every row of the sheet does no harm.

The rows of one unit and date give at most one reading, so they must agree
on the odometer or leave it blank. A unit and date whose odometers are all
blank give no reading and no problem.

From Excel, format the date column as `yyyy-mm-dd`, then save as "CSV
UTF-8 (Comma delimited)". A value may hold a comma if it is quoted, as
Excel quotes it. No value may hold a line break: `\copy` reads the file a
line at a time (section 4 names the error).

## 3. The dry run

In one transaction, after step 1, with the file's name in place of
`<file>`:

```sql
BEGIN;
SELECT set_config('app.tenant_id', '<tenant id>', true);
-- step 1's statement
CREATE TEMP TABLE sheet_file (n bigint GENERATED ALWAYS AS IDENTITY, line text) ON COMMIT DROP;
\copy sheet_file (line) FROM '/load/<file>' WITH (FORMAT csv, QUOTE E'\x01', DELIMITER E'\x02')
CREATE TEMP VIEW sheet_text AS
  SELECT COALESCE(string_agg(COALESCE(line, ''), E'\n' ORDER BY n), '') AS doc FROM sheet_file;
SELECT * FROM app.odometer_import_problems((SELECT doc FROM sheet_text));
SELECT * FROM app.odometer_import_preview((SELECT doc FROM sheet_text));
SELECT sum(to_load) AS readings_to_load, sum(on_record) AS already_on_record,
       sum(rows_without_reading) AS rows_without_reading
  FROM app.odometer_import_preview((SELECT doc FROM sheet_text));
ROLLBACK;
```

`\copy` reads the file line by line as text, with no character treated as a
quote or a separator, so it reaches Postgres as written and is parsed there.

The first `SELECT` lists every problem, each with its line in the file, its
column and a sentence. With any problem the preview is empty: fix the file
(section 4) and run the dry run again. With none, the preview gives one row
per unit the file names: the readings it would load, those already on
record, the rows that give no reading (a trailer's, or a blank odometer),
and the first and last day and km it would load or finds on record.

## 4. Reading the problems

| Problem | What to fix |
| --- | --- |
| `the file is empty; ...` | The file has no header. Save it again from the template. |
| `the header has no X column` | Add the column, named exactly as shown. |
| `the header names X n times; name it once` | Rename or remove the extra column. |
| `this fleet has no history horizon, ...` | The fleet is not activated. Activate it first (step 1). |
| `a value that does not start with a quote holds one; ...` | A `"` inside a value. Quote the whole value and double the `"`, or remove it. |
| `a closing quote is followed by more of the value; ...` | Text after a closing `"`. Put the whole value inside the quotes. |
| `a quote opened on this line is never closed, ...` | A `"` with no partner. Close it or remove it. |
| `this row has n values and the header names m columns` | A row with a missing or extra comma. Make it match the header. |
| `no unit in this fleet has the fleet number 'X'` | A typo, or a unit not yet in the platform. Correct the number, or add the unit first. |
| `inspection_date 'X' is not a date written YYYY-MM-DD` | Format the date column as `yyyy-mm-dd` and save again. |
| `inspection_date X is on or after this fleet's history horizon, ...` | That sheet is live history. Remove the row; inspections and manual entry carry it. |
| `odometer_km 'X' is not a whole number of kilometres; write digits only` | Remove spaces, separators and decimals. |
| `X on D has n different odometers in this file (...)` | The sheet's rows disagree. Check the paper sheet and key one odometer. |
| `X already has ... on record, and this file gives n km` | The platform already holds another reading for that day. Check the sheet; a reading on record is never changed. |
| `... is below the reading before it, ...` | The reading is lower than the one before it, named with its day and source. Check both. |
| `... is above the reading after it, ...` | The reading is higher than the one after it. Check both. |
| `... climbs n km in d days from ...; this fleet's ceiling is c km a day` | More distance than the fleet's daily ceiling allows. Usually a mistyped digit. |

A neighbour named `from this file, line n` is another reading in the same
file. Every problem in the file is listed at once, and a unit and date with
any problem give no reading until it is fixed.

Two errors stop the load at `\copy`, before any check runs and before a
problem list prints:

- `unquoted newline found in data`: a value holds a line break in a CRLF
  file, typically a cell typed with Alt+Enter in Excel. Remove the line
  break.
- `invalid byte sequence for encoding "UTF8"`: the file was not saved as
  "CSV UTF-8 (Comma delimited)". Save it again in that format.

Nothing loads in either case.

## 5. The commit

Once the dry run lists no problem, run step 3 again with its `ROLLBACK;`
replaced by:

```sql
SELECT app.odometer_import_commit((SELECT doc FROM sheet_text)) AS readings_loaded;
COMMIT;
```

Expect `readings_loaded` to equal the dry run's `readings_to_load`. The
function checks the file again and, with any problem, refuses with `TY038`
and writes nothing: `ROLLBACK;`. Run the dry run and the commit against
production, once the fleet is activated there with its horizon set. Staging
holds no customer data (`provision-a-tenant.md`): to practise a file's
format there, use one made for Sandbox Fleet.

After a commit the fleet's horizon is fixed (`TY039`), since moving it
would reclassify the imported history. Loading the same file again writes
nothing: every reading is already on record.

## Not covered here

- Correcting a reading the checks accepted. The history is written once
  (DR-018), and a compensating record is a decision of its own (spec,
  Non-goals).
- Position readings from the same sheets: TYRE-453.
- Vehicle and tyre import: TYRE-454.
