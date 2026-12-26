---
paths:
  - 'db/seeds/**'
---

# Seeds

Change the generator, never the SQL it writes. That SQL is not committed. `make db-seeds-check`
runs each one twice and compares the output. It cannot catch a date read from the clock, so
never use one in Python.

- **One source for each fact.** Axle configurations and exception rules come from
  `tenant_library.py`. The settings a tenant starts with come from `seed_policy.py`. The test
  tenants and real ones both read them.
- **SQL text is quoted in one place.** A generator quotes a value with `sql_literal` from
  `sql_text.py`, never by hand.
- **Test data goes in Sandbox Fleet** (`33333333-...`). The rows of `11111111-...` are the
  pinned figures, and `22222222-...` is the control for isolation.
- **A real tenant** comes from `provision_tenant.py` and
  `docs/runbooks/provision-a-tenant.md`, never from a test generator. Its tyre sizes, brands
  and patterns come from `app.seed_tenant_catalogue()` and `app.provision_catalogue()`, which
  the test generators never call. This repo is public, so a real tenant's file never enters it.
- **`gen_seed_demo.py`** writes the demonstration tenant for staging. It uses the pinned
  tenant's IDs, so never load it into the `tyre` database. It moves its dates to the load day
  in SQL, and it never names the real fleet.
- **`gen_seed_volume.py`** fills Sandbox Fleet, for measuring speed and for the pictures of the
  visual check, which loads it into a database of its own. By hand, load it with `make db-volume` straight after
  `make db-reset`, run nothing else until it ends, and reset again afterwards.

`make db-provision-test` tests provisioning and the demonstration load on databases of its own.
Run it when you change either.
