.DEFAULT_GOAL := help
SHELL := /bin/bash

# Make expands a command-line variable when it exports it, so $(shell ...) in
# the value would run. $(value) exports it verbatim. An inherited COMMIT=1 must
# not load, so a name nobody typed is unexported.
define typed_only
ifeq ($(origin $(1)),command line)
override $(1) := $$(value $(1))
export $(1)
else
unexport $(1)
endif
endef
$(foreach name,T S A F COMMIT P G N ON FROM RUN ID SIDE WALK,$(eval $(call typed_only,$(name))))

override CLOUD_SWITCH :=
ifeq ($(CLOUD),1)
override CLOUD_SWITCH += CLOUD=1
endif
ifeq ($(CLAUDE_CODE_REMOTE),true)
override CLOUD_SWITCH += CLAUDE_CODE_REMOTE=true
endif

ifeq ($(CLOUD_SWITCH),)
CLOUD_PRE :=
CLOUD_TEST_PRE :=
CLOUD_API_PRE :=
else
CLOUD_PRE := $(if $(filter 0,$(MAKELEVEL)),cloud-mode)
CLOUD_TEST_PRE := cloud-mode cloud-env-check
CLOUD_API_PRE := cloud-env-check
endif

cloud_skip = SKIPPED in a cloud session: $(1): $(2). CI runs it: $(3), $(4).

# vitest's default of one worker per core makes jsdom tests time out on a
# developer's PC.
ifeq ($(CI),)
export VITEST_MAX_WORKERS ?= 4
endif

PG_CONTAINER ?= tyre-pg
PG_PORT      ?= 5433
PG_DB        ?= tyre

# A container outlives a docker run that is ended, so a stopped check finds its
# own by this label.
CHECK_LABEL = $(if $(CHECK_RUN),--label check-run=$(CHECK_RUN))
DOCKER_RUN = MSYS_NO_PATHCONV=1 docker run --rm $(CHECK_LABEL)

ifeq ($(CLOUD_SWITCH),)
PSQL_SUPER ?= docker exec -i $(PG_CONTAINER) psql -U postgres -d $(PG_DB)
PSQL_APP   ?= docker exec -i $(PG_CONTAINER) psql -U app_login -d $(PG_DB)

MIGRATE ?= MSYS_NO_PATHCONV=1 docker compose run --rm $(CHECK_LABEL) migrate \
             -path=/migrations \
             -database "postgres://postgres:postgres@postgres:5432/$(PG_DB)?sslmode=disable"

PSQL_SERVER = docker exec -i $(PG_CONTAINER) psql -U postgres
ROLE_LOCK = bash scripts/role-lock.sh $(PG_CONTAINER) env
else
PSQL_SERVER = psql -h localhost -p $(PG_PORT) -U postgres
endif

# python3 on stock Windows is a Microsoft Store stub, so it is run, not just
# looked up.
PYTHON ?= $(eval PYTHON := $(shell python3 -c "print()" >/dev/null 2>&1 && echo python3 || echo python))$(PYTHON)

RUFF_VERSION ?= 0.16.8
RUFF ?= $(PYTHON) -m ruff

.PHONY: help
help: ## Show this help
	@grep -hE '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | \
	  awk 'BEGIN{FS=":.*?## "}{printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2}'

.PHONY: db-up
db-up: ## Start Postgres 16, in Docker or as the cloud session's own cluster
ifeq ($(CLOUD_SWITCH),)
	docker compose up -d postgres
	@until docker exec $(PG_CONTAINER) pg_isready -U postgres -q; do sleep 0.5; done
else
	@bash scripts/cloud-db-up.sh $(PG_PORT)
endif
	@echo "postgres ready on $(PG_PORT)"

.PHONY: db-seeds
db-seeds: ## Regenerate the machine-generated seed SQL
	cd db/seeds && $(PYTHON) gen_seed_configurations.py && $(PYTHON) gen_seed_fixture.py && $(PYTHON) gen_seed_demo.py

.PHONY: db-seeds-check
db-seeds-check: ## Assert every seed generator is deterministic (mirrors the CI-only gate)
	@tmp_a=$$(mktemp) && tmp_b=$$(mktemp) && trap 'rm -f "$$tmp_a" "$$tmp_b"' EXIT && \
	cd db/seeds && $(PYTHON) gen_seed_configurations.py && $(PYTHON) gen_seed_fixture.py && $(PYTHON) gen_seed_volume.py && $(PYTHON) gen_seed_demo.py && cd ../.. && \
	sha256sum db/seeds/002_seed_configurations.sql db/seeds/003_seed_fixture.sql db/seeds/006_seed_volume.sql db/seeds/demo_tenant.sql > "$$tmp_a" && \
	cd db/seeds && $(PYTHON) gen_seed_configurations.py && $(PYTHON) gen_seed_fixture.py && $(PYTHON) gen_seed_volume.py && $(PYTHON) gen_seed_demo.py && cd ../.. && \
	sha256sum db/seeds/002_seed_configurations.sql db/seeds/003_seed_fixture.sql db/seeds/006_seed_volume.sql db/seeds/demo_tenant.sql > "$$tmp_b" && \
	diff "$$tmp_a" "$$tmp_b" && echo "seed generation is deterministic"

DB_EMPTY = DROP SCHEMA IF EXISTS app CASCADE; DROP TABLE IF EXISTS public.schema_migrations;

.PHONY: db-reset
db-reset: db-up db-seeds ## Drop everything, re-run all migrations, load seeds; PG_DB=name does it to a database of that name
ifeq ($(CLOUD_SWITCH),)
	PSQL="$(PSQL_SERVER)" bash scripts/database.sh create "$(PG_DB)"
endif
	echo "$(DB_EMPTY)" | $(PSQL_SUPER) -v ON_ERROR_STOP=1 -q
	$(ROLE_LOCK) $(MIGRATE) up
	$(PSQL_SUPER) -v ON_ERROR_STOP=1 -q < db/seeds/002_seed_configurations.sql
	$(PSQL_SUPER) -v ON_ERROR_STOP=1 -q < db/seeds/003_seed_fixture.sql
	@echo "migrations and seeds applied"

.PHONY: db-drop
db-drop: ## Drop the database that PG_DB names, if db-reset made it; never tyre
	PSQL="$(PSQL_SERVER)" bash scripts/database.sh drop "$(PG_DB)"

.PHONY: db-volume
db-volume: db-up ## Fill Sandbox Fleet to measure speed, or with SIZE=small for the visual check; db-reset puts the pinned state back
	cd db/seeds && $(PYTHON) gen_seed_volume.py $(SIZE)
	@set -e; start=$$(date +%s); \
	$(PSQL_SUPER) -v ON_ERROR_STOP=1 -q < db/seeds/006_seed_volume.sql; \
	echo "volume loaded in $$(( $$(date +%s) - start ))s; the database is now off the pinned state, make db-reset restores it"
	$(PSQL_SUPER) -v ON_ERROR_STOP=1 -qc "ANALYZE;"

.PHONY: db-explain
db-explain: ## EXPLAIN (ANALYZE, BUFFERS) the dashboard's reads over the volume tenant
	$(PSQL_APP) -v ON_ERROR_STOP=1 < db/perf/dashboard.sql

.PHONY: db-test
db-test: ## Run the verification suite as a NON-SUPERUSER (the only valid way)
	set -o pipefail; cat db/tests/helpers.sql db/tests/004_tests.sql | $(PSQL_APP) -v ON_ERROR_STOP=1

.PHONY: db-test-privileged
db-test-privileged: ## Negative controls that need a superuser to STAGE (db/tests/005_privileged.sql)
	set -o pipefail; cat db/tests/helpers.sql db/tests/005_privileged.sql | $(PSQL_SUPER) -v ON_ERROR_STOP=1

.PHONY: db-routines-check
db-routines-check: ## Compare db/routines with the migrated database, and test that comparison
	PSQL="$(PSQL_SUPER)" node scripts/routines.test.mjs
	PSQL="$(PSQL_SUPER)" node scripts/routines.mjs check

.PHONY: db-migration
db-migration: ## Write what changed in db/routines into a new migration: make db-migration N=short_name [F="routine ..."]
	@set -f; PSQL="$(PSQL_SUPER)" node scripts/routines.mjs migration "$$N" $$F
	@node scripts/check-migrations.mjs --write

.PHONY: db-migration-replace
db-migration-replace: ## Let the migration that failed on staging be corrected in place: make db-migration-replace N=82
	@node scripts/check-migrations.mjs --replace "$$N"

ifeq ($(CLOUD_SWITCH),)
PROVISION_MIGRATE = docker compose run --rm $(CHECK_LABEL) migrate -path=/migrations
PROVISION_HOSTPORT = postgres:5432
else
PROVISION_MIGRATE = $(firstword $(MIGRATE)) -path=db/migrations
PROVISION_HOSTPORT = localhost:$(PG_PORT)
endif

.PHONY: db-provision-test
db-provision-test: db-up ## Test provisioning, activation and the demonstration load on fresh databases
ifneq ($(CLOUD_SWITCH),)
	@bash scripts/cloud-preflight.sh migrate
endif
	PG_DB="$(PG_DB)" PSQL="$(PSQL_SERVER)" ROLE_LOCK="$(ROLE_LOCK)" \
	MIGRATE="$(PROVISION_MIGRATE)" \
	PG_HOSTPORT=$(PROVISION_HOSTPORT) PYTHON="$(PYTHON)" bash scripts/provision-tenant.test.sh

.PHONY: db-shell
db-shell: ## Interactive psql as the application role
	docker exec -it $(PG_CONTAINER) psql -U app_login -d $(PG_DB)

# psql does not substitute variables inside -c, so T goes into the SQL as text.
# The uuid check is what keeps it safe.
.PHONY: provision-catalogue
provision-catalogue: db-up ## Load a tenant's catalogue file locally (T=<tenant uuid> F=<file>)
	@[[ "$$T" =~ ^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$$ ]] || { echo "usage: make provision-catalogue T=<tenant uuid> F=<catalogue file>"; exit 2; }
	@[ -f "$$F" ] || { echo "no catalogue file at $$F"; exit 2; }
	$(PSQL_APP) -v ON_ERROR_STOP=1 -q -1 \
	  -c "CREATE TEMP TABLE catalogue_file (n bigint GENERATED ALWAYS AS IDENTITY, line text)" \
	  -c "\copy catalogue_file (line) FROM pstdin WITH (FORMAT csv, QUOTE E'\x01', DELIMITER E'\x02')" \
	  -c "SELECT set_config('app.tenant_id', '$$T', true) AS tenant" \
	  -c "SELECT name AS fleet FROM app.tenant WHERE id = app.current_tenant_id()" \
	  -c "SELECT * FROM app.provision_catalogue((SELECT app.catalogue_file_parse(string_agg(line, E'\n' ORDER BY n)) FROM catalogue_file))" \
	  < "$$F"

# psql does not substitute variables inside -c, so T goes into the SQL as text.
# The uuid check in sheet_import is what keeps it safe.
sheet_psql = $(PSQL_APP) -v ON_ERROR_STOP=1 -q -1 \
  -c "CREATE TEMP TABLE sheet_file (n bigint GENERATED ALWAYS AS IDENTITY, line text)" \
  -c "\copy sheet_file (line) FROM pstdin WITH (FORMAT csv, QUOTE E'\x01', DELIMITER E'\x02')" \
  -c "CREATE TEMP VIEW sheet_text AS SELECT COALESCE(string_agg(COALESCE(line, ''), E'\n' ORDER BY n), '') AS doc FROM sheet_file" \
  -c "SELECT set_config('app.tenant_id', '$$T', true) AS tenant" \
  -c "SELECT name AS fleet FROM app.tenant WHERE id = app.current_tenant_id()" \
  $(SHEET_SHOW)

define sheet_import
@[[ "$$T" =~ ^[0-9a-fA-F]{8}-([0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$$ ]] || { echo "usage: make $@ T=<tenant uuid> F=<file> [COMMIT=1]"; exit 2; }
@[ -f "$$F" ] || { echo "no file at $$F"; echo "usage: make $@ T=<tenant uuid> F=<file> [COMMIT=1]"; exit 2; }
@if [ "$${COMMIT-}" = 1 ]; then \
  $(sheet_psql) $(SHEET_COMMIT) < "$$F"; \
else \
  $(sheet_psql) -c "SELECT 'nothing was written: this was a dry run, and COMMIT=1 loads the file' AS dry_run" < "$$F"; \
fi
endef

.PHONY: import-odometer
import-odometer: SHEET_SHOW = \
  -c "SELECT * FROM app.odometer_import_problems((SELECT doc FROM sheet_text))" \
  -c "SELECT * FROM app.odometer_import_preview((SELECT doc FROM sheet_text))" \
  -c "SELECT sum(to_load) AS readings_to_load, sum(on_record) AS already_on_record, sum(rows_without_reading) AS rows_without_reading FROM app.odometer_import_preview((SELECT doc FROM sheet_text))"
import-odometer: SHEET_COMMIT = -c "SELECT app.odometer_import_commit((SELECT doc FROM sheet_text)) AS readings_loaded"
import-odometer: db-up ## Load a tenant's odometer history, a dry run unless COMMIT=1 (T=<tenant uuid> F=<file>)
	$(sheet_import)

.PHONY: record-consent
record-consent: db-up ## Record or withdraw a tenant's consent locally (T=<tenant uuid> P=<purpose> G=<true|false> N=<notice version> [ON=<YYYY-MM-DD>])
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

GO_IMAGE ?= golang:1.27-alpine@sha256:d200d2dd76b03a99b52651fd1325aff7dcd35422c35c01bac56571b0507f3deb
GO_RUN   = $(DOCKER_RUN) \
  -v "$(CURDIR)/api:/app" -w /app -v tyre-gomodcache:/go/pkg/mod -v tyre-gocache:/root/.cache
API_DATABASE_URL = postgres://app_login:dev@tyre-pg:5432/$(PG_DB)?sslmode=disable
GO_DOCKER = $(GO_RUN) --network tyreplatform_default \
  -e TEST_DATABASE_URL="$(API_DATABASE_URL)" \
  -e TEST_ADMIN_DATABASE_URL="postgres://postgres:postgres@tyre-pg:5432/$(PG_DB)?sslmode=disable" \
  -e TEST_JOB_DATABASE_URL="postgres://app_job:dev@tyre-pg:5432/$(PG_DB)?sslmode=disable" \
  $(GO_IMAGE)

ifeq ($(CLOUD_SWITCH),)
GO_API = $(GO_RUN) $(GO_IMAGE)
GOFMT = gofmt
else
GO_API = cd api &&
GOFMT = "$$(go env GOROOT)/bin/gofmt"
endif

.PHONY: api-test
api-test: $(CLOUD_API_PRE) ## Run the Go tests; the integration tests need db-up
	echo "ALTER ROLE app_login PASSWORD 'dev'; ALTER ROLE app_job PASSWORD 'dev';" | $(ROLE_LOCK) $(PSQL_SUPER) -q
ifeq ($(CLOUD_SWITCH),)
	$(GO_DOCKER) go test -count=1 -tags devheader ./...
else
	cd api && go test -count=1 -tags devheader ./...
endif

.PHONY: api-run
api-run: $(CLOUD_API_PRE) ## Run the API locally on :8080 (needs db-up and, outside a cloud session, a .env file)
	echo "ALTER ROLE app_login PASSWORD 'dev';" | $(ROLE_LOCK) $(PSQL_SUPER) -q
ifeq ($(CLOUD_SWITCH),)
	$(GO_RUN) --network tyreplatform_default --env-file .env -e DATABASE_URL="$(API_DATABASE_URL)" -p 8080:8080 \
	  $(GO_IMAGE) go run -tags devheader ./cmd/api
else
	cd api && DATABASE_URL="$$TEST_DATABASE_URL" APP_DEV_TENANT_HEADER=1 go run -tags devheader ./cmd/api
endif

VISUAL_API = go build -tags devheader -o /tmp/visual-api ./cmd/api && { /tmp/visual-api & cat >/dev/null; kill $$!; }

# It ends when its input closes, so it cannot outlive the script that started it.
.PHONY: visual-api
visual-api: $(CLOUD_API_PRE)
	echo "ALTER ROLE app_login PASSWORD 'dev';" | $(ROLE_LOCK) $(PSQL_SUPER) -q
ifeq ($(CLOUD_SWITCH),)
	$(GO_RUN) -i --name $(PG_DB) --network tyreplatform_default -e DATABASE_URL="$(API_DATABASE_URL)" -e APP_DEV_TENANT_HEADER=1 \
	  -p 127.0.0.1:$(VISUAL_PORT):8080 $(GO_IMAGE) sh -c '$(VISUAL_API)'
else
	cd api && DATABASE_URL="$$TEST_DATABASE_URL" APP_DEV_TENANT_HEADER=1 PORT=$(VISUAL_PORT) sh -c '$(VISUAL_API)'
endif

.PHONY: visual-data-save
visual-data-save:
	set -o pipefail; $(subst psql,pg_dump,$(PSQL_SERVER)) -d $(PG_DB) | gzip > "$$VISUAL_DATA"

.PHONY: visual-data-load
visual-data-load: db-up
ifeq ($(CLOUD_SWITCH),)
	PSQL="$(PSQL_SERVER)" bash scripts/database.sh create "$(PG_DB)"
endif
	echo "$(DB_EMPTY)" | $(PSQL_SUPER) -v ON_ERROR_STOP=1 -q
	set -o pipefail; gunzip -c "$$VISUAL_DATA" | $(PSQL_SUPER) -v ON_ERROR_STOP=1 -q
	$(PSQL_SUPER) -v ON_ERROR_STOP=1 -qc "ANALYZE;"

.PHONY: api-release-check
api-release-check: ## Check that the release binary names no dev header
ifeq ($(CLOUD_SWITCH),)
	docker build --target build --output type=cacheonly api
else
	@echo "$(call cloud_skip,api-release-check,the check is the image's own build stage,Go,Release binary names no dev header)"
endif

BICEP_IMAGE ?= tyre-bicep:0.47.16
ACTIONLINT_IMAGE ?= rhysd/actionlint:1.7.12@sha256:b1934ee5f1c509618f2508e6eb47ee0d3520686341fec936f3b79331f9315667
BICEP_RUN = $(DOCKER_RUN) -v "$(CURDIR)/infra:/src" $(BICEP_IMAGE)

.PHONY: infra-lint
infra-lint: ## Lint the Bicep templates, and check the workflows' limits, token and deploy order
ifeq ($(CLOUD_SWITCH),)
	docker build -q -t $(BICEP_IMAGE) -f infra/bicep.Dockerfile infra
	@for f in platform.bicep app.bicep acr-pull.bicep migrate.bicep; do \
	  out=$$($(BICEP_RUN) lint $$f 2>&1); st=$$?; echo "$$out"; \
	  [ $$st -eq 0 ] || { echo "bicep lint $$f exited $$st"; exit 1; }; \
	  if grep -q "Warning" <<<"$$out"; then echo "bicep lint $$f: a warning fails the gate"; exit 1; fi; \
	done
	@for p in app.staging app.prod platform.staging platform.prod migrate.staging migrate.prod; do \
	  $(DOCKER_RUN) -e API_IMAGE=lint.example/tyre-api:lint -e REVISION_SUFFIX=lint -e MIGRATE_IMAGE=lint.example/tyre-migrate:lint \
	    -e PG_ADMIN_PASSWORD=lint -e DEPLOYER_OBJECT_ID=00000000-0000-0000-0000-000000000000 -e DEV_MACHINE_IP=192.0.2.1 \
	    -e OWNER_ALERT_EMAIL=owner@example.invalid \
	    -v "$(CURDIR)/infra:/src" $(BICEP_IMAGE) build-params $$p.bicepparam --stdout >/dev/null \
	    || { echo "bicep build-params $$p.bicepparam failed"; exit 1; }; \
	done
	$(DOCKER_RUN) -v "$(CURDIR):/repo" -w /repo $(ACTIONLINT_IMAGE) -color
else
	@echo "$(call cloud_skip,Bicep lint and build-params,the Bicep CLI runs from a Docker image,Infrastructure and workflows,Bicep and workflow lint)"
	@echo "$(call cloud_skip,actionlint,actionlint runs from a Docker image,Infrastructure and workflows,Bicep and workflow lint)"
endif
	node scripts/check-workflows.mjs --self-test
	node scripts/check-workflows.mjs

.PHONY: web-test
web-test: ## Frontend tests
	cd web && npm test

install_browsers = @cd web && npx --no-install playwright install $(if $(CLOUD_SWITCH),--with-deps )$(1) || \
  { [ -d node_modules/@playwright/test ] || echo "Playwright is not installed: run npm ci in web/ first" >&2; exit 1; }

.PHONY: web-production
web-production: ## Test the production bundle in Chromium, under its CSP and config.json
	$(call install_browsers,chromium)
	cd web && npm run e2e:production

.PHONY: deploy-gate-test
deploy-gate-test: ## Test the deploy gate, with stub az and curl
	bash scripts/deploy-gate.test.sh

.PHONY: deploy-guard-test
deploy-guard-test: ## Test what the deploy refuses, on real git history with stub docker and az
	bash scripts/deploy-guard.test.sh

.PHONY: deploy-smoke-test
deploy-smoke-test: ## Test the smoke check after a deploy, with a stub curl
	bash scripts/deploy-smoke.test.sh

.PHONY: deploy-roles-test
deploy-roles-test: ## Test the deploy's check of its Azure roles, with a stub az
	bash scripts/deploy-roles.test.sh

.PHONY: deploy-migrate-test
deploy-migrate-test: ## Test the deploy's migration job, with stub az and migrate
	bash scripts/deploy-migrate.test.sh
	bash scripts/migration-head.test.sh
	bash scripts/migrate-entry.test.sh

.PHONY: migration-compat-test
migration-compat-test: ## Test the check that the serving release still works on the new schema, with stubs
	bash scripts/migration-compat.test.sh

.PHONY: migration-files-test
migration-files-test: ## Test the list of migrations and what may change in it, on real git history
	bash scripts/migration-files.test.sh

.PHONY: migrate-failure-test
migrate-failure-test: ## Test that a migration which fails at its end leaves nothing, in a Postgres of its own
ifeq ($(CLOUD_SWITCH),)
	bash scripts/migrate-failure.test.sh
else
	@echo "$(call cloud_skip,migrate-failure-test,it starts Postgres and migrate from Docker images,Infrastructure and workflows,Script and hook cases)"
endif

.PHONY: visual-needed
visual-needed: ## Say whether this branch changes what somebody sees: make visual-needed [FROM=<commit>]
	@bash scripts/visual-check.sh needed "$$FROM"

.PHONY: visual-gate
visual-gate: ## Check that somebody looked at the last screen change: make visual-gate [RUN=<run folder>]
	@bash scripts/visual-check.sh gate "$$RUN"

.PHONY: visual-shots
visual-shots: ## Take pictures of one side of a change; node scripts/visual-shots.mjs --help says how
	$(call install_browsers,chromium)
	@node scripts/visual-shots.mjs "$$SIDE" "$$RUN" "$$ID" "$$WALK" "$$FROM"

.PHONY: visual-page
visual-page: ## Make one page of a look's report and pictures: make visual-page RUN=<run folder> ID=<id>
	@node scripts/visual-page.mjs "$$RUN" "$$ID"

.PHONY: visual-check-test
visual-check-test: ## Test when a change needs a look, what the gate refuses, and the page of pictures
	bash scripts/visual-check.test.sh
	node scripts/visual-shots.test.mjs

.PHONY: web-bundle
web-bundle: ## Check the driver's first download: its size budget, its sign-in code and its build values
	node scripts/check-capture-bundle.mjs --self-test
	cd web && npm run build && npm run bundle:check
	node scripts/check-dist-dev-strings.mjs --self-test
	node scripts/check-dist-dev-strings.mjs
	node scripts/check-dist-sign-in.mjs --self-test
	node scripts/check-dist-sign-in.mjs
	node scripts/write-web-config.mjs --self-test

.PHONY: e2e
e2e: ## Browser smoke tests (reseeds first; needs `make api-run` running)
	@curl -s -o /dev/null http://localhost:8080/api/me \
	  || { echo "API not reachable on :8080. Run 'make api-run' first"; exit 1; }
ifeq ($(CLOUD_SWITCH),)
	@api=$$(docker ps -q --filter publish=8080); \
	docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' $$api 2>/dev/null | grep -qxF 'DATABASE_URL=$(API_DATABASE_URL)' \
	  || { echo "The API on :8080 does not use the database $(PG_DB), which this resets. Run 'make api-run' with the same PG_DB"; exit 1; }
endif
	$(MAKE) db-reset
	$(call install_browsers,chromium webkit)
	cd web && npm run e2e

.PHONY: deps-age
deps-age: ## Assert nothing in the web lockfile is younger than the .npmrc window
	node scripts/check-release-age.mjs

.PHONY: pipeline
pipeline: hooks-install ## One job from triage to a reviewed PR: make pipeline T=TYRE-nnn, or several keys in quotes for a bundle of small fixes
	@bash scripts/pipeline.sh "$$T"

.PHONY: pipeline-launch-test
pipeline-launch-test: ## Test the pipeline launcher, with a stub claude
	bash scripts/pipeline.test.sh

.PHONY: run-database-test
run-database-test: ## Test that PG_DB names the database everywhere, and the lock on roles, in a Postgres of its own
ifeq ($(CLOUD_SWITCH),)
	bash scripts/run-database.test.sh
else
	@echo "$(call cloud_skip,run-database-test,it starts Postgres from a Docker image,Infrastructure and workflows,Script and hook cases)"
endif

.PHONY: pipeline-review-test
pipeline-review-test: ## Test the review script, with a stub claude
	bash scripts/pipeline-review.test.sh

.PHONY: pipeline-wait
pipeline-wait: ## Wait S whole seconds, 1 to 600, in the foreground, as close-out does before it looks again
	@bash scripts/pipeline-wait.sh "$$S"

.PHONY: pipeline-wait-test
pipeline-wait-test: ## Test what the wait refuses, and a wait of 1 s
	bash scripts/pipeline-wait.test.sh

.PHONY: pipeline-usage
pipeline-usage: ## Print a run's token usage per agent: make pipeline-usage A="--since 2026-11-25T05:00:00Z --until 2026-11-25T16:00:00Z"
	@set -f; node scripts/pipeline-usage.mjs $$A

.PHONY: pipeline-usage-test
pipeline-usage-test: ## Test the usage sum on planted transcripts
	node scripts/pipeline-usage.test.mjs

.PHONY: hooks-install
hooks-install: ## Point git at .githooks, so pre-push refuses a push to develop or main
	@git config core.hooksPath .githooks

.PHONY: guard-check
guard-check: ## Prove, read-only, the develop ruleset, the gh token, the push hook and git's credential; CLOUD=1 runs rows 1 to 3
	@bash scripts/guard-check.sh $(if $(filter 1,$(CLOUD)),--cloud)

.PHONY: guard-check-test
guard-check-test: ## Test the guard check's rows, with a stub gh and a recording git
	bash scripts/guard-check.test.sh

.PHONY: hooks-test
hooks-test: ## Test the hooks, with real pushes through pre-push
	bash scripts/hooks.test.sh

.PHONY: cloud-path-test
cloud-path-test: ## Test how the targets behave in a cloud session, by dry runs and stubs
	bash scripts/cloud-path.test.sh

.PHONY: ci-changes-test
ci-changes-test: ## Test which CI jobs a pull request's files need, and the CI result job's verdict
	bash scripts/ci-changes.test.sh

.PHONY: py-tools
py-tools: ## Install/upgrade the pinned Python tooling (ruff) for db/seeds
	$(PYTHON) -m pip install --quiet ruff==$(RUFF_VERSION)

.PHONY: py-tools-check
py-tools-check:
	@v=$$($(PYTHON) -m ruff --version 2>/dev/null | awk '{print $$2}'); \
	[ "$$v" = "$(RUFF_VERSION)" ] || { \
	  echo "ruff $(RUFF_VERSION) required, found: $${v:-not installed}. Run: make py-tools"; \
	  exit 1; \
	}

ifneq ($(CLOUD_SWITCH),)
.PHONY: cloud-mode
cloud-mode:
	@echo "Cloud mode ($(CLOUD_SWITCH)): the gates that need Docker are skipped and named, and the PR's CI runs them."
	@bash scripts/cloud-preflight.sh go

.PHONY: cloud-env-check
cloud-env-check:
	@bash scripts/cloud-preflight.sh env
endif

.PHONY: npm-release-age-check
npm-release-age-check:
	@cd web && age=$$(npm config get min-release-age); \
	[ "$$age" = "14" ] || { echo "min-release-age is '$$age', expected 14. web/.npmrc not read"; exit 1; }; \
	have=$$(npm -v); need=11.10.0; \
	[ "$$(printf '%s\n%s\n' "$$need" "$$have" | sort -V | head -1)" = "$$need" ] \
	  || { echo "npm $$have ignores min-release-age; need >= $$need. Install a newer npm."; exit 1; }; \
	echo "min-release-age=$$age enforced by npm $$have"

.PHONY: fmt
fmt: $(CLOUD_PRE) py-tools-check ## Format everything
	$(GO_API) $(GOFMT) -w .
	cd web && npm run format
	$(RUFF) format db/seeds
	node scripts/check-migrations.mjs --write

.PHONY: lint
lint: $(CLOUD_PRE) py-tools-check npm-release-age-check ## Run every format and lint check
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
	node scripts/check-ruling-numbers.mjs --self-test
	node scripts/check-ruling-numbers.mjs
	node scripts/check-go-pins.mjs --self-test
	node scripts/check-go-pins.mjs
	node scripts/check-money-types.mjs --self-test
	node scripts/check-money-types.mjs
	node scripts/check-migrations.mjs --self-test
	node scripts/check-migrations.mjs --base "$$(git merge-base origin/develop HEAD)"
	node scripts/check-job-log-contract.mjs --self-test
	node scripts/check-job-log-contract.mjs
	node scripts/check-api-alert-contract.mjs --self-test
	node scripts/check-api-alert-contract.mjs
	$(MAKE) web-bundle

.PHONY: test
test: $(CLOUD_TEST_PRE) db-reset db-test db-test-privileged db-routines-check db-provision-test api-test web-test web-production ## Run the product's tests: database, Go and web

# The longest come first, so that none is left to run alone at the end. Windows
# starts programs no faster past six at a time.
TOOLS_TESTS := migration-compat-test migration-files-test deploy-roles-test guard-check-test deploy-gate-test pipeline-review-test \
  hooks-test deploy-smoke-test check-changed-test cloud-path-test visual-check-test deploy-migrate-test deploy-guard-test ci-changes-test \
  migrate-failure-test run-database-test pipeline-wait-test pipeline-launch-test pipeline-usage-test

.PHONY: tools-test
tools-test: ## Run the tests of our own scripts, hooks and workflows, side by side
	@cpus=$$(nproc); $(MAKE) --no-print-directory -k -j"$$((cpus < 6 ? cpus : 6))" --output-sync=target $(TOOLS_TESTS)

.PHONY: check-changed
check-changed: hooks-install fmt ## Lint, and run every test of each folder this branch touches
	CHECK_CLOUD='$(CLOUD_SWITCH)' bash scripts/check-changed.sh

.PHONY: check-changed-test
check-changed-test: ## Test which targets check-changed runs, with a stub make
	bash scripts/check-changed.test.sh

.PHONY: check
check: hooks-install fmt ## Run what CI runs, or in a cloud session what needs no Docker
	CHECK_CLOUD='$(CLOUD_SWITCH)' bash scripts/check-changed.sh all
