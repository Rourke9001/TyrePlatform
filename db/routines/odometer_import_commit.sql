CREATE OR REPLACE FUNCTION app.odometer_import_commit(p_text text)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  tid   constant uuid := app.current_tenant_id();
  nprob int;
  loads jsonb;
  r     record;
  n     int := 0;
BEGIN
  SELECT count(*) FILTER (WHERE x.problem IS NOT NULL),
         jsonb_agg(DISTINCT jsonb_build_object('vehicle_id', x.vehicle_id, 'reading_date', x.reading_date,
                                               'odometer_km', x.odometer_km)) FILTER (WHERE x.outcome = 'LOAD')
    INTO nprob, loads
    FROM app.odometer_import_rows(p_text) x;
  IF nprob > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'TY038',
      MESSAGE = format('the file has %s problems and nothing was written; the dry run lists them', nprob);
  END IF;
  -- In date order. Out of order, a later reading would meet an older neighbour over a
  -- longer gap, and be refused where the check passed it.
  FOR r IN SELECT * FROM jsonb_to_recordset(COALESCE(loads, '[]')) AS j(vehicle_id uuid, reading_date date, odometer_km bigint)
            ORDER BY j.vehicle_id, j.reading_date LOOP
    INSERT INTO app.vehicle_odometer_reading (tenant_id, vehicle_id, reading_date, odometer_km, source, imported)
    VALUES (tid, r.vehicle_id, r.reading_date, r.odometer_km, 'IMPORT', true);
    n := n + 1;
  END LOOP;
  RETURN n;
END $function$;

REVOKE ALL ON FUNCTION app.odometer_import_commit FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.odometer_import_commit TO app_rw;
