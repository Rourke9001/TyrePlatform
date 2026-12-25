\set ON_ERROR_STOP on
SET ROLE :"role";

BEGIN;
SELECT set_config('app.tenant_id', :'tenant', true) AS tenant \g /dev/null
UPDATE app.tenant
   SET state = 'ACTIVE',
       history_horizon = app.tenant_today(timezone)
 WHERE id = app.current_tenant_id() AND state = 'PROVISIONING'
RETURNING id, name, state, history_horizon \gset activated_
SELECT set_config('provision.returned', :'activated_id' || ' ' || :'activated_state' || ' ' || :'activated_history_horizon', true) \g /dev/null
DO $$
DECLARE
  want text;
BEGIN
  SELECT format('%s ACTIVE %s', t.id, app.tenant_today(t.timezone)) INTO want
    FROM app.tenant t WHERE t.id = app.current_tenant_id();
  IF current_setting('provision.returned') IS DISTINCT FROM want THEN
    RAISE EXCEPTION 'FAIL A1: activation returned %, expected %', current_setting('provision.returned'), want;
  END IF;
END $$;
COMMIT;

BEGIN;
SELECT set_config('app.tenant_id', :'tenant', true) AS tenant \g /dev/null
DO $$
DECLARE
  n int;
BEGIN
  WITH again AS (
    UPDATE app.tenant
       SET state = 'ACTIVE',
           history_horizon = app.tenant_today(timezone)
     WHERE id = app.current_tenant_id() AND state = 'PROVISIONING'
    RETURNING id)
  SELECT count(*) INTO n FROM again;
  IF n <> 0 THEN
    RAISE EXCEPTION 'FAIL A2: a second activation touched % rows', n;
  END IF;
END $$;
ROLLBACK;
RESET ROLE;

\o /dev/null
SELECT set_config('provision.tenant', :'tenant', false), set_config('provision.ahead', :'ahead', false);
\o
DO $$
DECLARE
  this date;
  later date;
BEGIN
  IF current_setting('provision.ahead') = '' THEN
    RETURN;
  END IF;
  SELECT history_horizon INTO this FROM app.tenant WHERE id = current_setting('provision.tenant')::uuid;
  SELECT history_horizon INTO later FROM app.tenant WHERE id = current_setting('provision.ahead')::uuid;
  IF later IS NULL OR this IS NULL OR later <= this THEN
    RAISE EXCEPTION 'FAIL A3: horizon % is not later than %', later, this;
  END IF;
END $$;

\echo 'activated: all checks passed'
