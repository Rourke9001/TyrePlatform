.DEFAULT_GOAL := help
SHELL := /bin/bash

# Make expands a command-line variable when it exports it, so $(shell ...) in
# the value would run. $(value) exports it verbatim.
ifeq ($(origin T),command line)
override T := $(value T)
export T
endif

ifeq ($(origin S),command line)
override S := $(value S)
export S
endif

ifeq ($(origin LOG),command line)
override LOG := $(value LOG)
export LOG
else
unexport LOG
endif

ifeq ($(origin PLAN),command line)
override PLAN := $(value PLAN)
export PLAN
else
unexport PLAN
endif

ifeq ($(origin A),command line)
override A := $(value A)
export A
else
unexport A
endif

ifeq ($(origin COMMIT),command line)
override COMMIT := $(value COMMIT)
export COMMIT
else
unexport COMMIT
endif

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
CLOUD_PRE := cloud-mode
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

ifeq ($(CLOUD_SWITCH),)
PSQL_SUPER ?= docker exec -i $(PG_CONTAINER) psql -U postgres -d $(PG_DB)
PSQL_APP   ?= docker exec -i $(PG_CONTAINER) psql -U app_login -d $(PG_DB)

MIGRATE ?= MSYS_NO_PATHCONV=1 docker compose run --rm migrate \
             -path=/migrations \
             -database "postgres://postgres:postgres@postgres:5432/$(PG_DB)?sslmode=disable"
endif

# python3 on stock Windows is a Microsoft Store stub, so it is run, not just
# looked up.
PYTHON ?= $(shell python3 -c "print()" >/dev/null 2>&1 && echo python3 || echo python)

RUFF_VERSION ?= 0.16.8
RUFF ?= $(PYTHON) -m ruff

.PHONY: help
help: ## Show this help
	@grep -hE '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | \
	  awk 'BEGIN{FS=":.*?## "}{printf "  \033[36m%-16s\033[0m %s\n", $$1, $$2}'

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
	echo "DROP SCHEMA IF EXISTS app CASCADE; DROP TABLE IF EXISTS public.schema_migrations;" | $(PSQL_SUPER) -v ON_ERROR_STOP=1 -q
	$(MIGRATE) up
	$(PSQL_SUPER) -v ON_ERROR_STOP=1 -q < db/seeds/002_seed_configurations.sql
	$(PSQL_SUPER) -v ON_ERROR_STOP=1 -q < db/seeds/003_seed_fixture.sql
	@echo "migrations and seeds applied"

.PHONY: db-volume
db-volume: db-up ## Load the Sandbox Fleet volume tenant (TYRE-247); db-reset restores the pinned state
	cd db/seeds && $(PYTHON) gen_seed_volume.py
	@set -e; start=$$(date +%s); \
	$(PSQL_SUPER) -v ON_ERROR_STOP=1 -q < db/seeds/006_seed_volume.sql; \
	echo "volume loaded in $$(( $$(date +%s) - start ))s; the database is now off the pinned state, make db-reset restores it"
	$(PSQL_SUPER) -v ON_ERROR_STOP=1 -qc "ANALYZE;"

.PHONY: db-explain
db-explain: ## EXPLAIN (ANALYZE, BUFFERS) the dashboard read path over the volume tenant (TYRE-247)
	$(PSQL_APP) -v ON_ERROR_STOP=1 < db/perf/dashboard.sql

.PHONY: db-test
db-test: ## Run the verification suite as a NON-SUPERUSER (the only valid way)
	set -o pipefail; cat db/tests/helpers.sql db/tests/004_tests.sql | $(PSQL_APP) -v ON_ERROR_STOP=1

.PHONY: db-test-privileged
db-test-privileged: ## Negative controls that need a superuser to STAGE (db/tests/005_privileged.sql)
	set -o pipefail; cat db/tests/helpers.sql db/tests/005_privileged.sql | $(PSQL_SUPER) -v ON_ERROR_STOP=1

ifeq ($(CLOUD_SWITCH),)
PROVISION_PSQL = docker exec -i $(PG_CONTAINER) psql -U postgres
PROVISION_MIGRATE = docker compose run --rm migrate -path=/migrations
PROVISION_HOSTPORT = postgres:5432
else
PROVISION_PSQL = psql -h localhost -p $(PG_PORT) -U postgres
PROVISION_MIGRATE = $(firstword $(MIGRATE)) -path=db/migrations
PROVISION_HOSTPORT = localhost:$(PG_PORT)
endif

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

# psql does not substitute variables inside -c, so T goes into the SQL as text.
# The uuid check is what keeps it safe.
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

# psql does not substitute variables inside -c, so T goes into the SQL as text.
# The uuid check in sheet_import is what keeps it safe.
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

GO_IMAGE ?= golang:1.27-alpine@sha256:d200d2dd76b03a99b52651fd1325aff7dcd35422c35c01bac56571b0507f3deb
GO_RUN   = MSYS_NO_PATHCONV=1 docker run --rm \
  -v "$(CURDIR)/api:/app" -w /app -v tyre-gomodcache:/go/pkg/mod
GO_DOCKER = $(GO_RUN) --network tyreplatform_default \
  -e TEST_DATABASE_URL="postgres://app_login:dev@tyre-pg:5432/tyre?sslmode=disable" \
  -e TEST_ADMIN_DATABASE_URL="postgres://postgres:postgres@tyre-pg:5432/tyre?sslmode=disable" \
  -e TEST_JOB_DATABASE_URL="postgres://app_job:dev@tyre-pg:5432/tyre?sslmode=disable" \
  $(GO_IMAGE)

ifeq ($(CLOUD_SWITCH),)
GO_API = $(GO_RUN) $(GO_IMAGE)
GOFMT = gofmt
else
GO_API = cd api &&
GOFMT = "$$(go env GOROOT)/bin/gofmt"
endif

.PHONY: api-test
api-test: $(CLOUD_API_PRE) ## Go tests (docker; needs db-up for the integration tests). In a cloud session, on the host in api/ with the environment's TEST_* URLs (TYRE-497)
	echo "ALTER ROLE app_login PASSWORD 'dev'; ALTER ROLE app_job PASSWORD 'dev';" | $(PSQL_SUPER) -q
ifeq ($(CLOUD_SWITCH),)
	$(GO_DOCKER) go test -tags devheader ./...
else
	cd api && go test -count=1 -tags devheader ./...
endif

.PHONY: api-run
api-run: ## Run the API locally on :8080 (needs db-up and a .env file)
	echo "ALTER ROLE app_login PASSWORD 'dev';" | $(PSQL_SUPER) -q
	$(GO_RUN) --network tyreplatform_default --env-file .env -p 8080:8080 \
	  $(GO_IMAGE) go run -tags devheader ./cmd/api

.PHONY: api-release-check
api-release-check: ## The release binary names no dev header (U103)
ifeq ($(CLOUD_SWITCH),)
	docker build --target build --output type=cacheonly api
else
	@echo "$(call cloud_skip,api-release-check,the check is the image's own build stage,Go,Release binary names no dev header)"
endif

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

.PHONY: e2e
e2e: ## Browser smoke tests (reseeds first; needs `make api-run` running)
	@curl -s -o /dev/null http://localhost:8080/api/me \
	  || { echo "API not reachable on :8080. Run 'make api-run' first"; exit 1; }
	$(MAKE) db-reset
	cd web && npx playwright install chromium webkit && npm run e2e

.PHONY: deps-age
deps-age: ## Assert nothing in the web lockfile is younger than the .npmrc window
	node scripts/check-release-age.mjs

.PHONY: pipeline
pipeline: hooks-install ## One job from triage to a reviewed PR: make pipeline T=TYRE-nnn, or several keys in quotes for a bundle of small fixes
	@bash scripts/pipeline.sh "$$T"

.PHONY: pipeline-launch-test
pipeline-launch-test: ## The pipeline launcher's key check and launch shape, models and environment included, with a stub claude (TYRE-412, TYRE-476)
	bash scripts/pipeline.test.sh

.PHONY: pipeline-review-test
pipeline-review-test: ## The review script's checks on a stub claude: exit, model, permissions, findings block, time bound (TYRE-476)
	bash scripts/pipeline-review.test.sh

.PHONY: pipeline-wait
pipeline-wait: ## Wait S whole seconds, 1 to 600, in the foreground, as close-out does before it looks again
	@bash scripts/pipeline-wait.sh "$$S"

.PHONY: pipeline-wait-test
pipeline-wait-test: ## The wait's refusals and a 1 s wait, direct and through make (TYRE-478)
	bash scripts/pipeline-wait.test.sh

.PHONY: pipeline-usage
pipeline-usage: ## A run's token usage per agent, from its session transcripts: make pipeline-usage A="--since 2026-11-25T05:00:00Z --until 2026-11-25T16:00:00Z" (TYRE-498)
	@set -f; node scripts/pipeline-usage.mjs $$A

.PHONY: pipeline-usage-test
pipeline-usage-test: ## The usage sum on planted transcripts: one count per reply, advisor calls, cache writes by lifetime, cold calls, its refusals, and A through make (TYRE-498)
	node scripts/pipeline-usage.test.mjs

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
	@echo "Cloud mode ($(CLOUD_SWITCH)): the gates that need Docker or a browser download are skipped and named, and the PR's CI runs them."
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
fmt: $(CLOUD_PRE) py-tools-check ## Format everything. In a cloud session gofmt is the toolchain's own, read in api/ (TYRE-497)
	$(GO_API) $(GOFMT) -w .
	cd web && npm run format
	$(RUFF) format db/seeds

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
tools-test: deploy-gate-test deploy-guard-test deploy-smoke-test deploy-roles-test deploy-migrate-test migration-compat-test pipeline-launch-test pipeline-review-test pipeline-wait-test pipeline-usage-test hooks-test guard-check-test cloud-path-test ci-changes-test check-changed-test ## The tests of our own scripts, hooks and workflows. CI's infra job runs this target, so the two lists cannot drift

.PHONY: check-changed
check-changed: fmt ## Lint, then every test of each folder this branch touches, in minutes. CI is the full gate (TYRE-513)
	CHECK_CLOUD='$(CLOUD_SWITCH)' bash scripts/check-changed.sh

.PHONY: check-changed-test
check-changed-test: ## Which targets check-changed runs for each kind of changed file, with a stub make (TYRE-513)
	bash scripts/check-changed.test.sh

.PHONY: check
check: hooks-install fmt lint test tools-test ## What CI runs. Run this before you commit. In a cloud session it runs the gates that need no Docker and names the rest, which the PR's CI runs (TYRE-497)
