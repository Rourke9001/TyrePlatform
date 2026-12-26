CREATE OR REPLACE FUNCTION app.lock_position_pairs(p_vehicles uuid[], p_positions uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  k record;
BEGIN
  -- Only READ COMMITTED takes a new snapshot after the wait. Above it, a pair filled
  -- and vacated since then would read as empty.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION USING ERRCODE = 'invalid_transaction_state',
      MESSAGE = format('a movement runs at read committed isolation, not %s',
                       current_setting('transaction_isolation')),
      HINT    = 'begin the transaction at READ COMMITTED, as the API does (BR-FIT-002)';
  END IF;
  FOR k IN SELECT DISTINCT hashtext(app.current_tenant_id() || '/' || pair.vehicle_id
                                    || '/' || pair.position_id) AS key
             FROM unnest(p_vehicles, p_positions) AS pair(vehicle_id, position_id)
            WHERE pair.vehicle_id IS NOT NULL AND pair.position_id IS NOT NULL
            ORDER BY 1 LOOP
    PERFORM pg_advisory_xact_lock(240, k.key);
  END LOOP;
END $function$;

REVOKE ALL ON FUNCTION app.lock_position_pairs FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.lock_position_pairs TO app_rw;
