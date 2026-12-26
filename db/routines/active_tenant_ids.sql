CREATE OR REPLACE FUNCTION app.active_tenant_ids()
 RETURNS SETOF uuid
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT t.id FROM app.tenant t WHERE t.state = 'ACTIVE'
$function$;

REVOKE ALL ON FUNCTION app.active_tenant_ids FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.active_tenant_ids TO app_job;
COMMENT ON FUNCTION app.active_tenant_ids IS
  'The ids of ACTIVE tenants, the only state whose users may sign in (FR-TEN-009, TYRE-376), for the daily job alone (app_job). Runs with row security off, so its body is its only tenant boundary; check 8c pins it (ADR-0025, TYRE-371).';
