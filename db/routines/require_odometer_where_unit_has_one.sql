CREATE OR REPLACE FUNCTION app.require_odometer_where_unit_has_one()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE k app.unit_kind;
BEGIN
  SELECT v.unit_kind INTO k FROM app.vehicle v
   WHERE v.id = NEW.vehicle_id AND v.tenant_id = NEW.tenant_id;

  IF k IS NULL OR k = 'TRAILER' THEN
    RETURN NEW;
  END IF;

  IF NEW.fitted_odometer IS NULL
     AND NOT (TG_OP = 'UPDATE'
              AND OLD.fitted_odometer IS NULL
              AND NEW.vehicle_id = OLD.vehicle_id) THEN
    RAISE EXCEPTION USING
      ERRCODE = 'TY009',
      MESSAGE = 'fitment odometer is required for a unit that has one',
      HINT    = 'record the reading shown on this unit at fitment; only a trailer, or a unit of unknown kind, may omit it';
  END IF;
  IF NEW.removed_at IS NOT NULL AND NEW.removed_odometer IS NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = 'TY009',
      MESSAGE = 'fitment odometer is required for a unit that has one',
      HINT    = 'record the reading shown on this unit at removal; without it the distance this tyre ran is unrecoverable';
  END IF;

  RETURN NEW;
END $function$;

COMMENT ON FUNCTION app.require_odometer_where_unit_has_one IS
  'FR-FIT-002 by unit kind (000025). TY009 maps to 422 in submitStatus (ADR-0012); app.fit_tyre, app.remove_tyre and app.rotate_tyres (000033) write app.fitment. 000025''s trailing comment is superseded by this one.';
