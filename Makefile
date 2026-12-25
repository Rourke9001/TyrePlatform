# Canonical commands. If you find yourself typing a raw docker or psql
# incantation twice, it belongs in here instead.
.DEFAULT_GOAL := help
SHELL := /bin/bash

# T is data the owner types (a key list or a tenant uuid). Make expands a
# command-line variable when it exports it to a recipe, so a $(shell ...) in T
# would run before any recipe checked it; held as a simple variable, it is
# exported verbatim (TYRE-470).
ifeq ($(origin T),command line)
override T := $(value T)
export T
endif

# S, the seconds the lead waits, is held as T is, so it reaches the script as
# data (TYRE-470, TYRE-478).
ifeq ($(origin S),command line)
override S := $(value S)
export S
endif

# LOG, where a gate step's output goes, is held as T is, so a path with make
# syntax in it reaches the script as data (TYRE-470, TYRE-498). A LOG from the
# caller's environment is not exported, so the script refuses rather than
# writing over the file it names.
ifeq ($(origin LOG),command line)
override LOG := $(value LOG)
export LOG
else
unexport LOG
endif

# PLAN, the plan file a wake watches, is held as LOG is (TYRE-470, TYRE-498).
ifeq ($(origin PLAN),command line)
override PLAN := $(value PLAN)
export PLAN
else
unexport PLAN
endif

# A, the usage script's arguments, is held as LOG is (TYRE-470, TYRE-498).
ifeq ($(origin A),command line)
override A := $(value A)
export A
else
unexport A
endif

# COMMIT, which turns a sheet import's dry run into a load, is held as LOG
# is (TYRE-470, TYRE-322). One left in the operator's environment is not
# exported, so it never commits.
ifeq ($(origin COMMIT),command line)
override COMMIT := $(value COMMIT)
export COMMIT
else
unexport COMMIT
endif

# Cloud mode: a cloud session has no Docker daemon, so make check runs its
# gates on the container's own tools there and names the ones it leaves to CI
# (TYRE-497, docs/superpowers/specs/2026-12-05-cloud-check-path-design.md).
# Claude Code sets CLAUDE_CODE_REMOTE=true in a cloud session, and any other
# value is local, as .claude/hooks/gh-token-required.sh reads it.
# guard-check reads CLOUD alone (TYRE-481).
override CLOUD_SWITCH :=
ifeq ($(CLOUD),1)
override CLOUD_SWITCH += CLOUD=1
endif
ifeq ($(CLAUDE_CODE_REMOTE),true)
override CLOUD_SWITCH += CLAUDE_CODE_REMOTE=true
endif

# Make expands a prerequisite list when it reads the rule, so these are set
# before any rule (TYRE-497).
ifeq ($(CLOUD_SWITCH),)
CLOUD_PRE :=
CLOUD_TEST_PRE :=
CLOUD_API_PRE :=
else
CLOUD_PRE := cloud-mode
CLOUD_TEST_PRE := cloud-mode cloud-env-check
CLOUD_API_PRE := cloud-env-check
endif

# A skip's line is all it does, and it exits 0. rg -n '^SKIPPED in a cloud
# session' finds every one in a log. No argument may hold a comma, since call
# splits on it (TYRE-497).
cloud_skip = SKIPPED in a cloud session: $(1): $(2). CI runs it: $(3), $(4).

# Four test workers on a developer's PC: with vitest's default of one per
# core, jsdom tests time out in files nobody changed (docs/lessons.md,
# 2026-10-01). CI sets CI and keeps vitest's default. A value already set wins.
ifeq ($(CI),)
export VITEST_MAX_WORKERS ?= 4
endif

PG_CONTAINER ?= tyre-pg
PG_PORT      ?= 5433
PG_DB        ?= tyre

# Cloud mode defines none of these three: the "TyrePlatform" environment sets
# them, and a default nobody runs is untested (TYRE-497, the spec's lead's
# call 4).
ifeq ($(CLOUD_SWITCH),)
# psql runs inside the container (no host psql on Windows); override
# PSQL_SUPER/PSQL_APP for a host client. The suite MUST run as app_login:
# superusers bypass RLS (000001_init.up.sql DEPLOYMENT NOTE). The one
# exception is db-test-privileged, which stages as postgres and probes as
# app_login, app_writer or app_job (db/CLAUDE.md).
PSQL_SUPER ?= docker exec -i $(PG_CONTAINER) psql -U postgres -d $(PG_DB)
PSQL_APP   ?= docker exec -i $(PG_CONTAINER) psql -U app_login -d $(PG_DB)

# migrate runs on the compose network so the same invocation works on any OS.
# MSYS_NO_PATHCONV stops Git Bash rewriting /migrations into a Windows path;
# it is inert everywhere else.
MIGRATE ?= MSYS_NO_PATHCONV=1 docker compose run --rm migrate \
             -path=/migrations \
             -database "postgres://postgres:postgres@postgres:5432/$(PG_DB)?sslmode=disable"
endif

# python3 on stock Windows is a Microsoft Store stub that opens a browser.
PYTHON ?= $(shell python3 -c "print()" >/dev/null 2>&1 && echo python3 || echo python)

# Pinned the same way staticcheck is (api/go.mod's `tool` directive): a
# version, not a floating latest, so a lint result does not depend on when it
# ran. db/seeds/ruff.toml carries the rule selection (TYRE-163). Unlike
# GO_IMAGE's toolchain, ruff runs against the host Python, so fmt/lint must
# not install into it on every run: that mutates host state and fails
# outright on a PEP 668 externally-managed host. `make py-tools` is the one
# place that writes; fmt/lint only assert the pin is already satisfied.
RUFF_VERSION ?= 0.16.8
RUFF ?= $(PYTHON) -m ruff

.PHONY: help
help: ## Show this help
	@grep -hE '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | \
	  awk 'BEGIN{FS=":.*?## "}{printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2}'

## ---------------------------------------------------------------- database

# Why a cloud session starts its own cluster: scripts/cloud-db-up.sh
# (TYRE-497).
.PHONY: db-up
db-up: ## Start Postgres 16 in docker, or in a cloud session the container's own cluster (TYRE-497)
ifeq ($(CLOUD_SWITCH),)
	docker compose up -d postgres
	@until docker exec $(PG_CONTAINER) pg_isready -U postgres -q; do sleep 0.5; done
else
	@bash scripts/cloud-db-up.sh $(PG_PORT)
endif
	@echo "postgres ready on $(PG_PORT)"

.PHONY: db-down
db-down: ## Stop and remove the database container
	docker compose down -v

.PHONY: db-seeds
db-seeds: ## Regenerate the machine-generated seed SQL
	cd db/seeds && $(PYTHON) gen_seed_configurations.py && $(PYTHON) gen_seed_fixture.py && $(PYTHON) gen_seed_demo.py

# Deliberately NOT in `make check` (needs a second regeneration and a hash
# compare, doubling db-reset's cost on every run); CI pays for that once per
# build (ci.yml, `database` job). This target is the same check, on demand,
# for a contributor auditing a generator change locally (TYRE-188 F6).
# gen_seed_volume.py is pure Python (random.Random(247), no DB connection,
# .claude/rules/db-seeds.md) and CI hashes every generator, so this does too.
.PHONY: db-seeds-check
db-seeds-check: ## Assert every seed generator is deterministic (mirrors the CI-only gate)
	@tmp_a=$$(mktemp) && tmp_b=$$(mktemp) && trap 'rm -f "$$tmp_a" "$$tmp_b"' EXIT && \
	cd db/seeds && $(PYTHON) gen_seed_configurations.py && $(PYTHON) gen_seed_fixture.py && $(PYTHON) gen_seed_volume.py && $(PYTHON) gen_seed_demo.py && cd ../.. && \
	sha256sum db/seeds/002_seed_configurations.sql db/seeds/003_seed_fixture.sql db/seeds/006_seed_volume.sql db/seeds/demo_tenant.sql > "$$tmp_a" && \
	cd db/seeds && $(PYTHON) gen_seed_configurations.py && $(PYTHON) gen_seed_fixture.py && $(PYTHON) gen_seed_volume.py && $(PYTHON) gen_seed_demo.py && cd ../.. && \
	sha256sum db/seeds/002_seed_configurations.sql db/seeds/003_seed_fixture.sql db/seeds/006_seed_volume.sql db/seeds/demo_tenant.sql > "$$tmp_b" && \
	diff "$$tmp_a" "$$tmp_b" && echo "seed generation is deterministic"

.PHONY: db-migrate
db-migrate: db-up ## Apply pending migrations (golang-migrate, versioned in schema_migrations)
	$(MIGRATE) up

.PHONY: db-reset
db-reset: db-up db-seeds ## Drop everything, re-run all migrations, load seeds
	@# ON_ERROR_STOP because these are two statements on one connection: without
	@# it a cancelled DROP SCHEMA still runs the DROP TABLE, and the next
	@# `migrate up` re-creates schema_migrations dirty at version 1.
	echo "DROP SCHEMA IF EXISTS app CASCADE; DROP TABLE IF EXISTS public.schema_migrations;" | $(PSQL_SUPER) -v ON_ERROR_STOP=1 -q
	$(MIGRATE) up
	$(PSQL_SUPER) -v ON_ERROR_STOP=1 -q < db/seeds/002_seed_configurations.sql
	$(PSQL_SUPER) -v ON_ERROR_STOP=1 -q < db/seeds/003_seed_fixture.sql
	@echo "migrations and seeds applied"

# Opt-in, never part of db-reset, db-test, test or check: the suite stays
# defined on the pinned fixture. Loads Sandbox Fleet for the dashboard
# read-path measurement (TYRE-247, B7 spec B7.1.5); BAC and Second Fleet
# rows never change. One transaction for the whole load, so run nothing
# else against the database until it returns (docs/lessons.md, 2026-09-16).
.PHONY: db-volume
db-volume: db-up ## Load the Sandbox Fleet volume tenant (TYRE-247); db-reset restores the pinned state
	cd db/seeds && $(PYTHON) gen_seed_volume.py
	@# set -e, not bare semicolons: a failed load followed by a successful
	@# echo exits 0 and make reports a load that never happened.
	@set -e; start=$$(date +%s); \
	$(PSQL_SUPER) -v ON_ERROR_STOP=1 -q < db/seeds/006_seed_volume.sql; \
	echo "volume loaded in $$(( $$(date +%s) - start ))s; the database is now off the pinned state, make db-reset restores it"
	@# autoanalyze is asynchronous, so a measurement run straight after the
	@# load can plan on pre-load statistics. ANALYZE makes the plan db-explain
	@# prints a function of the data, not of how long autovacuum happened to
	@# have been awake.
	$(PSQL_SUPER) -v ON_ERROR_STOP=1 -qc "ANALYZE;"

# Runs as app_login, not postgres: the plan must carry the RLS predicate the
# API's connection will carry. Run it cold (container just restarted) and
# again warm; the 500 ms budget applies to the warm run (B7 spec U26).
.PHONY: db-explain
db-explain: ## EXPLAIN (ANALYZE, BUFFERS) the dashboard read path over the volume tenant (TYRE-247)
	$(PSQL_APP) -v ON_ERROR_STOP=1 < db/perf/dashboard.sql

.PHONY: db-test
db-test: ## Run the verification suite as a NON-SUPERUSER (the only valid way)
	set -o pipefail; cat db/tests/helpers.sql db/tests/004_tests.sql | $(PSQL_APP) -v ON_ERROR_STOP=1

# The one target that runs as postgres, and never a substitute for db-test.
# What runs as postgres proves nothing about RLS, and its probes after SET
# LOCAL ROLE to app_login, app_writer or app_job do (db/CLAUDE.md). What it stages and
# why is the header of db/tests/005_privileged.sql (TYRE-38, B7 spec U12).
.PHONY: db-test-privileged
db-test-privileged: ## Negative controls that need a superuser to STAGE (db/tests/005_privileged.sql)
	set -o pipefail; cat db/tests/helpers.sql db/tests/005_privileged.sql | $(PSQL_SUPER) -v ON_ERROR_STOP=1

# The test's contract is a psql naming no database and a migrate with no
# -database (scripts/provision-tenant.test.sh), so cloud mode names its own
# psql and host, as CI's database job does (TYRE-497).
# Cloud mode's migrate is the command word of the environment's MIGRATE,
# whose binary need not be on PATH, and never a bare migrate (TYRE-497, the
# spec's lead's call 13).
ifeq ($(CLOUD_SWITCH),)
PROVISION_PSQL = docker exec -i $(PG_CONTAINER) psql -U postgres
PROVISION_MIGRATE = docker compose run --rm migrate -path=/migrations
PROVISION_HOSTPORT = postgres:5432
else
PROVISION_PSQL = psql -h localhost -p $(PG_PORT) -U postgres
PROVISION_MIGRATE = $(firstword $(MIGRATE)) -path=db/migrations
PROVISION_HOSTPORT = localhost:$(PG_PORT)
endif

# Databases of its own, never tyre, so the suite's pins and its tenant
# sweep stay defined on the fixture (TYRE-374). The test word-splits MIGRATE,
# so a leading NAME=value would run as a command: the cloud check stops on one.
.PHONY: db-provision-test
db-provision-test: db-up ## Tenant provisioning, activation and the demonstration load on fresh databases (TYRE-374)
ifneq ($(CLOUD_SWITCH),)
	@bash scripts/cloud-preflight.sh migrate
endif
	PSQL="$(PROVISION_PSQL)" \
	MIGRATE="$(PROVISION_MIGRATE)" \
	PG_HOSTPORT=$(PROVISION_HOSTPORT) PYTHON="$(PYTHON)" bash scripts/provision-tenant.test.sh

.PHONY: db-shell
db-shell: ## Interactive psql as the application role
	docker exec -it $(PG_CONTAINER) psql -U app_login -d $(PG_DB)

# Loads one tenant's catalogue file into the local database as app_login,
# so RLS binds the load as well as the function's own tenant predicate. The
# file reaches Postgres as raw text, read by \copy with no quote or
# separator character, and becomes jsonb there through
# app.catalogue_file_parse, so nothing else reads an amount (rule 2). psql
# does not interpolate a variable inside -c, so T is checked as a uuid
# before it is written into the SQL, and the fleet it names is printed
# first, because a wrong fleet's uuid passes every count. Staging and the
# pilot follow
# docs/runbooks/provision-a-tenant-catalogue.md (TYRE-369).
.PHONY: provision-catalogue
provision-catalogue: db-up ## Load a tenant's catalogue file locally (T=<tenant uuid> F=<file>, TYRE-369)
	@[[ "$$T" =~ ^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$$ ]] || { echo "usage: make provision-catalogue T=<tenant uuid> F=<catalogue file>"; exit 2; }
	@[ -f "$(F)" ] || { echo "no catalogue file at $(F)"; exit 2; }
	$(PSQL_APP) -v ON_ERROR_STOP=1 -q -1 \
	  -c "CREATE TEMP TABLE catalogue_file (n bigint GENERATED ALWAYS AS IDENTITY, line text)" \
	  -c "\copy catalogue_file (line) FROM pstdin WITH (FORMAT csv, QUOTE E'\x01', DELIMITER E'\x02')" \
	  -c "SELECT set_config('app.tenant_id', '$(T)', true) AS tenant" \
	  -c "SELECT name AS fleet FROM app.tenant WHERE id = app.current_tenant_id()" \
	  -c "SELECT * FROM app.provision_catalogue((SELECT app.catalogue_file_parse(string_agg(line, E'\n' ORDER BY n)) FROM catalogue_file))" \
	  < "$(F)"

# A tenant's keyed inspection sheets, loaded as app_login in one transaction:
# a dry run unless COMMIT=1, and only the value 1 commits. The file reaches
# Postgres as raw text, as provision-catalogue's does, and is parsed there.
# T is checked as a uuid before it is written into the SQL, since psql does
# not interpolate a variable inside -c (docs/lessons.md, 2026-10-15). A
# loader is a target that sets SHEET_SHOW, what the dry run prints, and
# SHEET_COMMIT, what the load runs; TYRE-453 adds its own.
sheet_psql = $(PSQL_APP) -v ON_ERROR_STOP=1 -q -1 \
  -c "CREATE TEMP TABLE sheet_file (n bigint GENERATED ALWAYS AS IDENTITY, line text)" \
  -c "\copy sheet_file (line) FROM pstdin WITH (FORMAT csv, QUOTE E'\x01', DELIMITER E'\x02')" \
  -c "CREATE TEMP VIEW sheet_text AS SELECT COALESCE(string_agg(COALESCE(line, ''), E'\n' ORDER BY n), '') AS doc FROM sheet_file" \
  -c "SELECT set_config('app.tenant_id', '$(T)', true) AS tenant" \
  -c "SELECT name AS fleet FROM app.tenant WHERE id = app.current_tenant_id()" \
  $(SHEET_SHOW)

define sheet_import
@[[ "$$T" =~ ^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$$ ]] || { echo "usage: make $@ T=<tenant uuid> F=<file> [COMMIT=1]"; exit 2; }
@[ -f "$(F)" ] || { echo "no file at $(F)"; echo "usage: make $@ T=<tenant uuid> F=<file> [COMMIT=1]"; exit 2; }
@if [ "$${COMMIT-}" = 1 ]; then \
  $(sheet_psql) $(SHEET_COMMIT) < "$(F)"; \
else \
  $(sheet_psql) -c "SELECT 'nothing was written: this was a dry run, and COMMIT=1 loads the file' AS dry_run" < "$(F)"; \
fi
endef

.PHONY: import-odometer
import-odometer: SHEET_SHOW = \
  -c "SELECT * FROM app.odometer_import_problems((SELECT doc FROM sheet_text))" \
  -c "SELECT * FROM app.odometer_import_preview((SELECT doc FROM sheet_text))" \
  -c "SELECT sum(to_load) AS readings_to_load, sum(on_record) AS already_on_record, sum(rows_without_reading) AS rows_without_reading FROM app.odometer_import_preview((SELECT doc FROM sheet_text))"
import-odometer: SHEET_COMMIT = -c "SELECT app.odometer_import_commit((SELECT doc FROM sheet_text)) AS readings_loaded"
import-odometer: db-up ## Load a tenant's odometer history, a dry run unless COMMIT=1 (T=<tenant uuid> F=<file>, TYRE-322)
	$(sheet_import)

# Records or withdraws one consent purpose for a tenant through
# app.record_consent, the writer provisioning and the runbook share (000059,
# FR-TEN-022). Each value is read from the environment, where make exports a
# command-line variable, and checked in the shell, so a quote in a value is
# refused rather than spliced into the recipe. The statements go on stdin,
# because psql interpolates a variable there and not inside -c
# (docs/lessons.md, 2026-10-15). ON is a day in the tenant's calendar,
# recorded as that day's first instant in the tenant's timezone whatever the
# session's TimeZone (rule 6), so an agreement dated the tenant's today is
# never refused as future (docs/lessons.md, 2026-09-01). With no ON, consent
# is dated now. Staging and production follow
# docs/runbooks/provision-a-tenant.md (TYRE-283).
.PHONY: record-consent
record-consent: db-up ## Record or withdraw a tenant's consent locally (T=<tenant uuid> P=<purpose> G=<true|false> N=<notice version> [ON=<YYYY-MM-DD>], TYRE-283)
	@[[ "$$T" =~ ^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$$ ]] || { echo "usage: make record-consent T=<tenant uuid> P=<purpose> G=<true|false> N=<notice version> [ON=<YYYY-MM-DD>]"; exit 2; }
	@[[ "$$P" =~ ^[A-Z_]+$$ ]] || { echo "P is a purpose code, such as SERVICE_DELIVERY"; exit 2; }
	@[[ "$$G" =~ ^(true|false)$$ ]] || { echo "G is true to grant or false to withdraw"; exit 2; }
	@notice_shape="^[A-Za-z0-9 ._:/()'-]+$$"; [[ "$$N" =~ $$notice_shape ]] || { echo "N is the notice version: letters, digits, spaces and . _ : / ( ) ' -"; exit 2; }
	@[[ -z "$$ON" || "$$ON" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$$ ]] || { echo "ON is the agreement's date, YYYY-MM-DD"; exit 2; }
	printf '%s\n' \
	  "SELECT set_config('app.tenant_id', :'tenant', true) AS tenant;" \
	  "SELECT name AS fleet FROM app.tenant WHERE id = app.current_tenant_id();" \
	  "SELECT app.record_consent(:'purpose', :'granted'::boolean, :'notice', COALESCE(NULLIF(:'on', '')::date::timestamp AT TIME ZONE (SELECT t.timezone FROM app.tenant t WHERE t.id = app.current_tenant_id()), now())) AS consent;" \
	  "SELECT purpose_code, granted, notice_version, occurred_at FROM app.v_tenant_consent_current WHERE tenant_id = app.current_tenant_id();" \
	| $(PSQL_APP) -v ON_ERROR_STOP=1 -q -1 -v tenant="$$T" -v purpose="$$P" -v granted="$$G" -v notice="$$N" -v on="$$ON"

## ---------------------------------------------------------------- api / web

# Go runs in docker (no host toolchain on Windows), joined to the compose
# network so integration tests reach tyre-pg. app_login's and app_job's
# passwords here are local-only; CI sets its own and staging's live in Key
# Vault.
GO_IMAGE ?= golang:1.27-alpine@sha256:d200d2dd76b03a99b52651fd1325aff7dcd35422c35c01bac56571b0507f3deb
GO_RUN   = MSYS_NO_PATHCONV=1 docker run --rm \
  -v "$(CURDIR)/api:/app" -w /app -v tyre-gomodcache:/go/pkg/mod
GO_DOCKER = $(GO_RUN) --network tyreplatform_default \
  -e TEST_DATABASE_URL="postgres://app_login:dev@tyre-pg:5432/tyre?sslmode=disable" \
  -e TEST_ADMIN_DATABASE_URL="postgres://postgres:postgres@tyre-pg:5432/tyre?sslmode=disable" \
  -e TEST_JOB_DATABASE_URL="postgres://app_job:dev@tyre-pg:5432/tyre?sslmode=disable" \
  $(GO_IMAGE)

# In a cloud session Go runs on the host in api/, where it switches to the
# toolchain api/go.mod pins when the installed one is older, and the gofmt on
# PATH stays the installed one, so cloud mode calls the selected toolchain's
# own (the spec's lead's call 12; TYRE-379, TYRE-497).
ifeq ($(CLOUD_SWITCH),)
GO_API = $(GO_RUN) $(GO_IMAGE)
GOFMT = gofmt
else
GO_API = cd api &&
GOFMT = "$$(go env GOROOT)/bin/gofmt"
endif

# No -race locally: the race detector needs cgo and a C toolchain, which
# golang:*-alpine does not carry. CI's ubuntu runner adds `-race`, so a data
# race is the one failure a green `make check` can still hand to CI.
# -tags devheader on every Go command but the release image (U103).
# -count=1 in a cloud session: a host run reuses a cached result, which a
# fresh container never had (TYRE-497).
.PHONY: api-test
api-test: $(CLOUD_API_PRE) ## Go tests (docker; needs db-up for the integration tests). In a cloud session, on the host in api/ with the environment's TEST_* URLs (TYRE-497)
	echo "ALTER ROLE app_login PASSWORD 'dev'; ALTER ROLE app_job PASSWORD 'dev';" | $(PSQL_SUPER) -q
ifeq ($(CLOUD_SWITCH),)
	$(GO_DOCKER) go test -tags devheader ./...
else
	cd api && go test -count=1 -tags devheader ./...
endif

# --env-file keeps the credentials out of the Makefile and out of git. The
# untracked .env sets what api/cmd/api/main.go reads: DATABASE_URL at least,
# and APP_DEV_TENANT_HEADER=1 for the dev switcher. Module cache volume means
# the first run compiles and later runs start in seconds.
.PHONY: api-run
api-run: ## Run the API locally on :8080 (needs db-up and a .env file)
	echo "ALTER ROLE app_login PASSWORD 'dev';" | $(PSQL_SUPER) -q
	$(GO_RUN) --network tyreplatform_default --env-file .env -p 8080:8080 \
	  $(GO_IMAGE) go run -tags devheader ./cmd/api

# U103: the check runs in api/Dockerfile's build stage, on the binary the
# image ships. cacheonly keeps the stage from being exported as an image on
# every lint.
# A cloud session has no Docker, and a native copy of the stage could drift
# from the image, so there it is skipped (U103, TYRE-497).
.PHONY: api-release-check
api-release-check: ## The release binary names no dev header (U103)
ifeq ($(CLOUD_SWITCH),)
	docker build --target build --output type=cacheonly api
else
	@echo "$(call cloud_skip,api-release-check,the check is the image's own build stage,Go,Release binary names no dev header)"
endif

# Bicep's binary and actionlint are pinned by digest (TYRE-79). Renovate
# tracks ACTIONLINT_IMAGE through renovate.json; the Bicep version is bumped
# by hand, together, in infra/bicep.Dockerfile's ADD, BICEP_IMAGE's tag and
# deploy.yml's az bicep install (TYRE-304). The image build is cached, so
# later runs start in seconds.
#
# bicep lint exits 0 on warnings, and a misspelled resource property is
# only a warning (BCP089), so any Warning line fails the target. The output
# is captured, not piped, so the status read is bicep's own.
#
# The env values only satisfy readEnvironmentVariable in the param files;
# nothing deploys here.
#
# The timeout and token-job checks read the workflows by line, self-test first
# (TYRE-49, TYRE-478, TYRE-438).
#
# Bicep and actionlint run from Docker images, so a cloud session skips them
# and keeps the workflow checks (TYRE-497).
BICEP_IMAGE ?= tyre-bicep:0.47.16
ACTIONLINT_IMAGE ?= rhysd/actionlint:1.7.12@sha256:b1934ee5f1c509618f2508e6eb47ee0d3520686341fec936f3b79331f9315667
BICEP_RUN = MSYS_NO_PATHCONV=1 docker run --rm -v "$(CURDIR)/infra:/src" $(BICEP_IMAGE)

.PHONY: infra-lint
infra-lint: ## Bicep lint on every template (warnings fail), every param file builds, actionlint on the workflows, every runs-on job has a timeout (TYRE-478), no job with the OIDC token runs npm and the web build's artifact outlives an approval (TYRE-438), and the deploy migrates before the app template applies (TYRE-434)
ifeq ($(CLOUD_SWITCH),)
	docker build -q -t $(BICEP_IMAGE) -f infra/bicep.Dockerfile infra
	@for f in platform.bicep app.bicep acr-pull.bicep migrate.bicep; do \
	  out=$$($(BICEP_RUN) lint $$f 2>&1); st=$$?; echo "$$out"; \
	  [ $$st -eq 0 ] || { echo "bicep lint $$f exited $$st"; exit 1; }; \
	  if grep -q "Warning" <<<"$$out"; then echo "bicep lint $$f: a warning fails the gate (TYRE-79)"; exit 1; fi; \
	done
	@for p in app.staging app.prod platform.staging platform.prod migrate.staging migrate.prod; do \
	  MSYS_NO_PATHCONV=1 docker run --rm -e API_IMAGE=lint.example/tyre-api:lint -e REVISION_SUFFIX=lint -e MIGRATE_IMAGE=lint.example/tyre-migrate:lint \
	    -e PG_ADMIN_PASSWORD=lint -e DEPLOYER_OBJECT_ID=00000000-0000-0000-0000-000000000000 -e DEV_MACHINE_IP=192.0.2.1 \
	    -e OWNER_ALERT_EMAIL=owner@example.invalid \
	    -v "$(CURDIR)/infra:/src" $(BICEP_IMAGE) build-params $$p.bicepparam --stdout >/dev/null \
	    || { echo "bicep build-params $$p.bicepparam failed"; exit 1; }; \
	done
	MSYS_NO_PATHCONV=1 docker run --rm -v "$(CURDIR):/repo" -w /repo $(ACTIONLINT_IMAGE) -color
else
	@echo "$(call cloud_skip,Bicep lint and build-params,the Bicep CLI runs from a Docker image,Infrastructure and workflows,Bicep and workflow lint)"
	@echo "$(call cloud_skip,actionlint,actionlint runs from a Docker image,Infrastructure and workflows,Bicep and workflow lint)"
endif
	node scripts/check-workflow-timeouts.mjs --self-test
	node scripts/check-workflow-timeouts.mjs
	node scripts/check-workflow-token-jobs.mjs --self-test
	node scripts/check-workflow-token-jobs.mjs
	node scripts/check-deploy-order.mjs --self-test
	node scripts/check-deploy-order.mjs

.PHONY: web-test
web-test: ## Frontend tests
	cd web && npm test

# Builds dist and serves it with vite preview on 4173, so it needs no stack:
# every identity provider and API call is stubbed (.claude/rules/web-e2e.md).
# A cloud session's network does not allow Playwright's Chromium download,
# so there it is skipped (TYRE-497).
.PHONY: web-production
web-production: ## The production bundle in Chromium under its CSP and config.json (TYRE-51)
ifeq ($(CLOUD_SWITCH),)
	cd web && npx playwright install chromium && npm run e2e:production
else
	@echo "$(call cloud_skip,web-production,the cloud's network does not allow Playwright's Chromium download,Browser smoke,Production bundle under its CSP)"
endif

.PHONY: deploy-gate-test
deploy-gate-test: ## The deploy gate's pass and fail cases, with stub az and curl (TYRE-79)
	bash scripts/deploy-gate.test.sh

.PHONY: deploy-guard-test
deploy-guard-test: ## The deploy refusals' cases, on real git history with stub docker and az (TYRE-397, TYRE-403)
	bash scripts/deploy-guard.test.sh

.PHONY: deploy-smoke-test
deploy-smoke-test: ## The post-deploy smoke's pass and fail cases, with a stub curl (TYRE-51)
	bash scripts/deploy-smoke.test.sh

.PHONY: deploy-roles-test
deploy-roles-test: ## The deploy's check of the API identity's roles, against a stub az that answers as ARM does (TYRE-438), the deploy role's four lists pinned, and each template naming only its own identity (TYRE-434)
	bash scripts/deploy-roles.test.sh

.PHONY: deploy-migrate-test
deploy-migrate-test: ## The migration job's start and judgement against a stub az, the head number the image reports, and what the migrate image's entry logs against a stub migrate (TYRE-434)
	bash scripts/deploy-migrate.test.sh
	bash scripts/migration-head.test.sh
	bash scripts/migrate-entry.test.sh

.PHONY: migration-compat-test
migration-compat-test: ## The migration check's added files, serving images, readiness read, test results, two-release line and run order, with stub gh, curl, docker, psql and python3 (TYRE-508)
	bash scripts/migration-compat.test.sh

.PHONY: web-bundle
web-bundle: ## The capture route's JavaScript budget (TYRE-238, ADR-0015), the sign-in library in the entry (U175), no dev identity in the build (TYRE-317), its sign-in values (TYRE-79) and the deploy's web config writer (TYRE-51)
	node scripts/check-capture-bundle.mjs --self-test
	cd web && npm run build && npm run bundle:check
	node scripts/check-dist-dev-strings.mjs --self-test
	node scripts/check-dist-dev-strings.mjs
	node scripts/check-dist-sign-in.mjs --self-test
	node scripts/check-dist-sign-in.mjs
	node scripts/write-web-config.mjs --self-test

# Not in `make test`: needs a live stack (make api-run, make db-reset) and
# CI runs it as its own job (TYRE-65). Reseed is mandatory: FR-INS-038
# refuses a second inspection of the same unit in the configured window, so
# a stale seed fails the first spec for an unrelated reason. db-reset is a
# recipe line, not a prerequisite, so the API reachability check runs first.
# webkit as well as chromium: the ios project is iPhone 14 (WebKit); android
# is Chromium emulation, no extra download.
.PHONY: e2e
e2e: ## Browser smoke tests (reseeds first; needs `make api-run` running)
	@curl -s -o /dev/null http://localhost:8080/api/me \
	  || { echo "API not reachable on :8080. Run 'make api-run' first"; exit 1; }
	$(MAKE) db-reset
	cd web && npx playwright install chromium webkit && npm run e2e

# Deliberately NOT in `make check`: it queries the npm registry for every
# locked package, so it needs network and must not turn an offline `make
# check` red. CI runs it on every PR, which is where a regenerated lockfile
# actually arrives.
.PHONY: deps-age
deps-age: ## Assert nothing in the web lockfile is younger than the .npmrc window
	node scripts/check-release-age.mjs

## ---------------------------------------------------------------- workflow

.PHONY: pipeline
pipeline: hooks-install ## One job from triage to a reviewed PR with an agent team: make pipeline T=TYRE-123, or T="TYRE-1 TYRE-2" for a small-fix bundle (TYRE-412, TYRE-470)
	@bash scripts/pipeline.sh "$$T"

.PHONY: pipeline-launch-test
pipeline-launch-test: ## The pipeline launcher's key check and launch shape, models and environment included, with a stub claude (TYRE-412, TYRE-476)
	bash scripts/pipeline.test.sh

.PHONY: pipeline-review-test
pipeline-review-test: ## The review script's checks on a stub claude: exit, model, permissions, findings block, time bound (TYRE-476)
	bash scripts/pipeline-review.test.sh

.PHONY: pipeline-wait
pipeline-wait: ## Wait S whole seconds, 1 to 600: the pipeline lead's bounded wait and its wake timer (TYRE-478)
	@bash scripts/pipeline-wait.sh "$$S"

.PHONY: pipeline-wait-test
pipeline-wait-test: ## The wait's refusals and a 1 s wait, direct and through make (TYRE-478)
	bash scripts/pipeline-wait.test.sh

# A is split into arguments at whitespace, with globbing off and no other
# shell parsing, so a quote in it is a literal character and a path with a
# space in it goes to the script by `node scripts/pipeline-usage.mjs` instead
# (TYRE-498).
.PHONY: pipeline-usage
pipeline-usage: ## A run's token usage per agent, from its session transcripts: make pipeline-usage A="--since 2026-11-25T05:00:00Z --until 2026-11-25T16:00:00Z" (TYRE-498)
	@set -f; node scripts/pipeline-usage.mjs $$A

.PHONY: pipeline-usage-test
pipeline-usage-test: ## The usage sum on planted transcripts: one count per reply, advisor calls, cache writes by lifetime, cold calls, its refusals, and A through make (TYRE-498)
	node scripts/pipeline-usage.test.mjs

# Literal make, not $(MAKE): make runs a $(MAKE) line even under make -n, and
# the script clears MAKEFLAGS, so a dry run would start a real gate (TYRE-498).
.PHONY: pipeline-lint-log
pipeline-lint-log: ## make lint into LOG, printing only the verdict and, on red, the last 40 lines (TYRE-498)
	@bash scripts/pipeline-gate-log.sh "$$LOG" make lint

.PHONY: pipeline-test-log
pipeline-test-log: ## make test into LOG, printing only the verdict and, on red, the last 40 lines (TYRE-498)
	@VITEST_MAX_WORKERS=4 bash scripts/pipeline-gate-log.sh "$$LOG" make test

.PHONY: pipeline-gate-log-test
pipeline-gate-log-test: ## The gate log's verdict, red tail, cleared environment and refusals, direct and through make (TYRE-498)
	bash scripts/pipeline-gate-log.test.sh

.PHONY: pipeline-snapshot
pipeline-snapshot: ## One line of the five values a wake compares: plan time, HEAD, tree, numstat, ledger time. Not pipeline-wait, the timer (TYRE-498)
	@bash scripts/pipeline-snapshot.sh "$$PLAN"

.PHONY: pipeline-snapshot-test
pipeline-snapshot-test: ## The snapshot's five values on an isolated repo, its refusals, and PLAN through make (TYRE-498)
	bash scripts/pipeline-snapshot.test.sh

.PHONY: hooks-install
hooks-install: ## Point git at .githooks, so pre-push refuses a push to develop or main (TYRE-473)
	@git config core.hooksPath .githooks

.PHONY: guard-check
guard-check: ## Read-only proof of the develop ruleset, the gh token, the push hook and git's credential; CLOUD=1 runs rows 1 to 3 only (docs/runbooks/github-access.md, TYRE-473, TYRE-481)
	@bash scripts/guard-check.sh $(if $(filter 1,$(CLOUD)),--cloud)

.PHONY: guard-check-test
guard-check-test: ## The guard check's rows on a temp repository, with a stub gh and a recording git (TYRE-473)
	bash scripts/guard-check.test.sh

.PHONY: hooks-test
hooks-test: ## The hooks: the pipe hook refuses a gate piped into anything, each one settings.json names and .githooks/pre-push is executable, the connector allow rules, the make wiring, the gh hook's registration and cases, and 35 real pushes through the pre-push hook (TYRE-473)
	bash scripts/hooks.test.sh

.PHONY: cloud-path-test
cloud-path-test: ## The cloud path's switch, checks, Postgres start and skips, by dry runs and stubs (TYRE-497)
	bash scripts/cloud-path.test.sh

.PHONY: ci-changes-test
ci-changes-test: ## CI's documents-only choice from a pull request's files, the CI result job's verdict, and every job in its needs (TYRE-513, U351)
	bash scripts/ci-changes.test.sh

## ---------------------------------------------------------------- aggregate

.PHONY: py-tools
py-tools: ## Install/upgrade the pinned Python tooling (ruff) for db/seeds
	$(PYTHON) -m pip install --quiet ruff==$(RUFF_VERSION)

# The one thing fmt/lint check before running ruff, so the failure names the
# fix instead of a stack trace from a missing or mismatched interpreter tool.
.PHONY: py-tools-check
py-tools-check:
	@v=$$($(PYTHON) -m ruff --version 2>/dev/null | awk '{print $$2}'); \
	[ "$$v" = "$(RUFF_VERSION)" ] || { \
	  echo "ruff $(RUFF_VERSION) required, found: $${v:-not installed}. Run: make py-tools"; \
	  exit 1; \
	}

# A cloud gate checks what it relies on before its first step, so a wrong Go
# or a missing variable stops it by name rather than as a false pass: without
# the TEST_* URLs the Go tests skip and print ok (docs/lessons.md, 2026-11-29;
# TYRE-497).
ifneq ($(CLOUD_SWITCH),)
.PHONY: cloud-mode
cloud-mode:
	@echo "Cloud mode ($(CLOUD_SWITCH)): the gates that need Docker or a browser download are skipped and named, and the PR's CI runs them."
	@bash scripts/cloud-preflight.sh go

.PHONY: cloud-env-check
cloud-env-check:
	@bash scripts/cloud-preflight.sh env
endif

# web/package.json's engines field is documentation, not a control: without
# `engine-strict` (deliberately unset, TYRE-188 F7: CI's e2e job runs `npm ci`
# on setup-node's bundled npm with no pin step and would break under it), npm
# only warns and never fails a `npm run`/`npm ci`. web/.npmrc's own comment
# already names the real risk: an npm below 11.10.0 silently enforces nothing
# (the 2026-08-20 lesson). This is the same assertion ci.yml's "Release-age
# gate is active" step runs, so a local make lint on the wrong npm fails the
# same way CI would.
.PHONY: npm-release-age-check
npm-release-age-check:
	@cd web && age=$$(npm config get min-release-age); \
	[ "$$age" = "14" ] || { echo "min-release-age is '$$age', expected 14. web/.npmrc not read"; exit 1; }; \
	have=$$(npm -v); need=11.10.0; \
	[ "$$(printf '%s\n%s\n' "$$need" "$$have" | sort -V | head -1)" = "$$need" ] \
	  || { echo "npm $$have ignores min-release-age; need >= $$need. Install a newer npm."; exit 1; }; \
	echo "min-release-age=$$age enforced by npm $$have"

.PHONY: fmt
fmt: $(CLOUD_PRE) py-tools-check ## Format everything. In a cloud session gofmt is the toolchain's own, read in api/ (TYRE-497)
	$(GO_API) $(GOFMT) -w .
	cd web && npm run format
	$(RUFF) format db/seeds

# Every line must be able to fail the target (TYRE-49): a gate that
# swallows its exit code reports success it did not earn. Same set and
# order as CI, so a green make lint means a green CI lint. staticcheck is
# pinned via api/go.mod's tool directive, and each release supports only
# the Go versions its notes name, so a staticcheck bump and a GO_IMAGE bump
# move together, never by unpinning the linter (TYRE-379).
#
# The money gate runs its self-test first so a run that finds nothing has
# proven it could have (rule 2, TYRE-36). Its web half is an ESLint rule and
# rides `npm run lint` above.
.PHONY: lint
lint: $(CLOUD_PRE) py-tools-check npm-release-age-check ## Format check, vet, staticcheck, Bicep lint, actionlint, eslint, tsc, comment standard, stylelint, Go pins, money paths, job log contract, API alert contract, bundle. In a cloud session the Go steps run on the host and the three Docker gates are skipped and named (TYRE-497)
	$(GO_API) sh -c 'out=$$($(GOFMT) -l .) || exit 1; test -z "$$out" || { echo "$$out"; echo "run make fmt"; exit 1; }'
	$(GO_API) go vet -tags devheader ./...
	$(GO_API) go tool staticcheck -tags devheader ./...
	$(MAKE) api-release-check
	$(MAKE) infra-lint
	cd web && npm run format:check && npm run lint && npm run lint:css && npm run typecheck
	$(RUFF) format --check db/seeds
	$(RUFF) check db/seeds
	node scripts/check-comment-style.test.mjs
	node scripts/check-comment-style.mjs --since origin/develop
	node scripts/check-go-pins.mjs --self-test
	node scripts/check-go-pins.mjs
	node scripts/check-money-types.mjs --self-test
	node scripts/check-money-types.mjs
	node scripts/check-job-log-contract.mjs --self-test
	node scripts/check-job-log-contract.mjs
	node scripts/check-api-alert-contract.mjs --self-test
	node scripts/check-api-alert-contract.mjs
	$(MAKE) web-bundle

.PHONY: test
test: $(CLOUD_TEST_PRE) db-reset db-test db-test-privileged db-provision-test api-test web-test web-production ## The product's tests: database, Go and web. In a cloud session on the environment's Postgres, with the browser test skipped and named (TYRE-497)

.PHONY: tools-test
tools-test: deploy-gate-test deploy-guard-test deploy-smoke-test deploy-roles-test deploy-migrate-test migration-compat-test pipeline-launch-test pipeline-review-test pipeline-wait-test pipeline-usage-test pipeline-gate-log-test pipeline-snapshot-test hooks-test guard-check-test cloud-path-test ci-changes-test check-changed-test ## The tests of our own scripts, hooks and workflows. CI's infra job runs this target, so the two lists cannot drift (TYRE-513)

.PHONY: check-changed
check-changed: fmt ## Lint, then every test of each folder this branch touches, in minutes. CI is the full gate (TYRE-513)
	CHECK_CLOUD='$(CLOUD_SWITCH)' bash scripts/check-changed.sh

.PHONY: check-changed-test
check-changed-test: ## Which targets check-changed runs for each kind of changed file, with a stub make (TYRE-513)
	bash scripts/check-changed.test.sh

.PHONY: check
check: hooks-install fmt lint test tools-test ## What CI runs. Run this before you commit. In a cloud session it runs the gates that need no Docker and names the rest, which the PR's CI runs (TYRE-497)
