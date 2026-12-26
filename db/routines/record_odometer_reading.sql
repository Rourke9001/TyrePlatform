CREATE OR REPLACE FUNCTION app.record_odometer_reading(p_vehicle uuid, p_day date, p_km bigint)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  PERFORM app.check_odometer_reading(p_vehicle, p_day, p_km);
  BEGIN
    INSERT INTO app.vehicle_odometer_reading (tenant_id, vehicle_id, reading_date, odometer_km, source)
    VALUES (app.current_tenant_id(), p_vehicle, p_day, p_km, 'MANUAL');
  EXCEPTION WHEN SQLSTATE 'TY001' OR SQLSTATE 'TY002' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY037',
      MESSAGE = 'Another reading reached this unit at the same moment; refresh and try again.';
  END;
END $function$;

REVOKE ALL ON FUNCTION app.record_odometer_reading FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_odometer_reading TO app_rw;
