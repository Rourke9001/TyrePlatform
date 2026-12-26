CREATE OR REPLACE FUNCTION app.record_photo(p_inspection_client_uuid uuid, p_vehicle_id uuid, p_position_id uuid, p_photo_client_uuid uuid, p_captured_at timestamp with time zone, p_size_bytes integer)
 RETURNS TABLE(photo_id uuid, storage_key text, created boolean)
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  rd uuid;
  prior record;
BEGIN
  SELECT r.id INTO rd
    FROM app.inspection i
    JOIN app.reading r ON r.tenant_id = i.tenant_id AND r.inspection_id = i.id
   WHERE i.tenant_id = app.current_tenant_id()
     AND i.client_uuid = p_inspection_client_uuid
     AND i.user_id = app.current_actor_id()
     AND r.vehicle_id = p_vehicle_id
     AND r.position_id = p_position_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY032',
      MESSAGE = 'no reading of an inspection you captured matches this photograph (FR-INS-023, ADR-0026)';
  END IF;

  SELECT p.id, p.storage_key, p.reading_id INTO prior
    FROM app.photo p
   WHERE p.tenant_id = app.current_tenant_id() AND p.client_uuid = p_photo_client_uuid;
  IF FOUND THEN
    IF prior.reading_id <> rd THEN
      RAISE EXCEPTION USING ERRCODE = 'TY033',
        MESSAGE = 'this photograph''s id is already recorded on another reading (FR-OFF-011)';
    END IF;
    RETURN QUERY SELECT prior.id, prior.storage_key, false;
    RETURN;
  END IF;

  RETURN QUERY
    INSERT INTO app.photo AS p (tenant_id, reading_id, client_uuid, captured_at, size_bytes)
    VALUES (app.current_tenant_id(), rd, p_photo_client_uuid, p_captured_at, p_size_bytes)
    RETURNING p.id, p.storage_key, true;
END $function$;

REVOKE ALL ON FUNCTION app.record_photo FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.record_photo TO app_rw;
