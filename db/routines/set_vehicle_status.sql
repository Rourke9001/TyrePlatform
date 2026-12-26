CREATE OR REPLACE FUNCTION app.set_vehicle_status(p_vehicle uuid, p_status app.vehicle_status, p_reason text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  v app.vehicle;
  n int;
BEGIN
  -- fit_tyre and rotate_tyres lock the same row, so a disposal waits for a fit in
  -- progress.
  SELECT * INTO v FROM app.vehicle veh WHERE veh.id = p_vehicle FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such unit in this fleet';
  END IF;
  IF p_status IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY016',
      MESSAGE = 'a status change names the status to move the unit to';
  END IF;
  IF v.status = 'DISPOSED' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY016',
      MESSAGE = 'this unit is DISPOSED; that is where a unit''s record ends',
      HINT    = 'receive it as a new unit if it comes back into the fleet (FR-VEH-005)';
  END IF;
  IF v.status = p_status THEN
    RAISE EXCEPTION USING ERRCODE = 'TY016',
      MESSAGE = format('this unit is already %s', p_status);
  END IF;

  IF p_status = 'DISPOSED' THEN
    SELECT count(*) INTO n FROM app.fitment f
     WHERE f.vehicle_id = p_vehicle AND f.removed_at IS NULL;
    IF n > 0 THEN
      RAISE EXCEPTION USING ERRCODE = 'TY016',
        MESSAGE = format('this unit still has fitted tyres (%s); they come off before it is disposed', n),
        HINT    = 'remove each fitment first (INV-2, FR-FIT-007)';
    END IF;
    IF NULLIF(btrim(COALESCE(p_reason, '')), '') IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'TY016',
        MESSAGE = 'a disposal records the reason the unit left the fleet',
        HINT    = 'give the reason (sold, written off, returned to lessor). FR-VEH-005';
    END IF;
  END IF;
  UPDATE app.vehicle veh SET status = p_status WHERE veh.id = p_vehicle;
END $function$;
