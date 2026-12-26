CREATE OR REPLACE FUNCTION app.snapshot_on_governing_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE snap_date date; insp_tenant uuid;
BEGIN
  SELECT i.tenant_id, (i.submitted_at AT TIME ZONE 'UTC')::date
    INTO insp_tenant, snap_date
    FROM app.inspection i WHERE i.id = NEW.inspection_id;
  IF insp_tenant IS DISTINCT FROM NEW.tenant_id THEN
    RAISE EXCEPTION 'reading % names an inspection outside its tenant', NEW.id
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.tyre_id IS NULL OR NEW.governing_tread_mm IS NULL THEN
    RETURN NULL;
  END IF;
  PERFORM app.reconcile_valuation_snapshots(NEW.tenant_id, snap_date, NEW.tyre_id, 'ON_CHANGE');
  RETURN NULL;
END $function$;
