CREATE OR REPLACE FUNCTION app.repair_snapshots_on_inspection_state()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE rec record;
BEGIN
  FOR rec IN
    SELECT DISTINCT s.tyre_id, s.as_at
      FROM app.reading r
      JOIN app.valuation_snapshot s
        ON s.tyre_id = r.tyre_id AND s.tenant_id = r.tenant_id
     WHERE r.inspection_id = NEW.id
       AND r.tenant_id = NEW.tenant_id
       AND s.as_at >= (NEW.submitted_at AT TIME ZONE 'UTC')::date
  LOOP
    PERFORM app.reconcile_valuation_snapshots(NEW.tenant_id, rec.as_at, rec.tyre_id, 'NEVER');
  END LOOP;
  RETURN NULL;
END $function$;
