CREATE OR REPLACE FUNCTION app.inspection_follows(p_tenant uuid, p_later uuid, p_earlier uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT COALESCE((SELECT (a.submitted_at, a.received_at, b.id) > (b.submitted_at, b.received_at, a.id)
                     FROM app.inspection a
                     JOIN app.inspection b ON b.tenant_id = p_tenant AND b.id = p_earlier
                    WHERE a.tenant_id = p_tenant AND a.id = p_later), false)
$function$;

REVOKE ALL ON FUNCTION app.inspection_follows FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.inspection_follows TO app_rw;
