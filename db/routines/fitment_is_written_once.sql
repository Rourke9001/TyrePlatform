CREATE OR REPLACE FUNCTION app.fitment_is_written_once()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  IF OLD.removed_at IS NOT NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = 'TY014',
      MESSAGE = 'a closed fitment cannot be changed',
      HINT    = 'record a compensating event instead (FR-FIT-015)';
  END IF;
  IF NEW.id                IS DISTINCT FROM OLD.id
  OR NEW.tyre_id           IS DISTINCT FROM OLD.tyre_id
  OR NEW.vehicle_id        IS DISTINCT FROM OLD.vehicle_id
  OR NEW.position_id       IS DISTINCT FROM OLD.position_id
  OR NEW.fitted_at         IS DISTINCT FROM OLD.fitted_at
  OR NEW.fitted_odometer   IS DISTINCT FROM OLD.fitted_odometer
  OR NEW.fitted_tread_mm   IS DISTINCT FROM OLD.fitted_tread_mm
  OR NEW.mount_orientation IS DISTINCT FROM OLD.mount_orientation
  OR NEW.tenant_id         IS DISTINCT FROM OLD.tenant_id
  OR NEW.created_at        IS DISTINCT FROM OLD.created_at
  OR NEW.created_by        IS DISTINCT FROM OLD.created_by THEN
    RAISE EXCEPTION USING
      ERRCODE = 'TY014',
      MESSAGE = 'an open fitment can only be closed, never edited',
      HINT    = 'close it with a reason and fit it again; a tyre turned on its rim is removed and fitted again';
  END IF;
  IF NEW.removed_at IS NULL
  AND (NEW.removed_odometer IS DISTINCT FROM OLD.removed_odometer
    OR NEW.removed_tread_mm IS DISTINCT FROM OLD.removed_tread_mm
    OR NEW.removal_reason   IS DISTINCT FROM OLD.removal_reason
    OR NEW.distance_km      IS DISTINCT FROM OLD.distance_km
    OR NEW.distance_source  IS DISTINCT FROM OLD.distance_source) THEN
    RAISE EXCEPTION USING
      ERRCODE = 'TY014',
      MESSAGE = 'an open fitment can only be closed, never edited',
      HINT    = 'a removal tread, distance or reason is part of the closure; set removed_at in the same statement (FR-FIT-014)';
  END IF;
  RETURN NEW;
END $function$;
