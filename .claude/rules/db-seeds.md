---
paths:
  - 'db/seeds/**'
---

# Seeds

`tenant_library.py` is the **single source of truth** for the axle
configuration library and the exception rule catalogue, and SRS Appendix I
was produced from the same model, so the spec and the seed data cannot
drift. `seed_policy.py` holds the policy values a tenant starts from. Every
generator and the provisioning path read both, so a provisioned tenant and
the fixture tenants cannot drift apart either. Change the generator, never
the generated SQL. The output is gitignored and CI asserts it is
deterministic.

A real tenant's catalogue comes from two functions, never from a
generator. `app.seed_tenant_catalogue()` copies the platform catalogue into
the bound tenant, and `app.provision_catalogue(p_payload jsonb)` loads the
tenant's own file (`docs/runbooks/provision-a-tenant-catalogue.md`,
TYRE-369). The fixture generators call neither, so each fixture tenant keeps
exactly the catalogue its generator writes.

`provision_tenant.py` writes one real tenant from a provisioning file kept
out of the repository, and its SQL calls `app.seed_tenant_catalogue()`
(`docs/runbooks/provision-a-tenant.md`, TYRE-374). The file's optional
`operating_groups` key gives the tenant its groups; without it the tenant
has none (TYRE-109). `app.v_estate_valuation`'s `OPERATING_GROUP` level
rolls the estate up by group, its NULL-key row every tyre in no group, so
the level sums to the tenant row (FR-RPT-017, suite section 89); no route
serves it yet (U280). `make db-provision-test`
proves it, with activation and the demonstration load, on databases of its
own, never `tyre`, and migrates one of them as a stand-in for `tyreadmin` to
prove 000061 to 000063 and 000067 to 000076 up, down and up again, and
000072 refused over a held count, and that `app_job` lists every
ACTIVE tenant through a listing that stand-in owns (TYRE-472, TYRE-371).

`gen_seed_volume.py` is the odd one out among the fixture generators: it
writes Sandbox Fleet's volume tenant for the dashboard read-path measurement
(TYRE-247) and is loaded only by `make db-volume`, never by `db-reset`, so
the verification suite stays defined on the pinned fixture. `gen_seed_demo.py`
writes `demo_tenant.sql`, the fixture's BAC tenant under demonstration names
for staging (U92, U116). It carries two operating groups, so a freshly
loaded demonstration tenant shows the unit form's picker; the fixture has
none. `db-reset` never loads it, because it reuses the
fixture's ids; `make db-provision-test` loads it into a database of its own.
CI hashes both with the other seeds.
