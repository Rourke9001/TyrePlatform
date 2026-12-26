CREATE OR REPLACE FUNCTION app.trip_is_ended_once()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  IF OLD.ended_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY028',
      MESSAGE = 'an ended trip is never changed',
      HINT    = 'start a new trip; trip history is never rewritten (FR-VEH-007)';
  END IF;
  IF NEW.ended_at IS NULL
  OR NEW.id                          IS DISTINCT FROM OLD.id
  OR NEW.tenant_id                   IS DISTINCT FROM OLD.tenant_id
  OR NEW.vehicle_id                  IS DISTINCT FROM OLD.vehicle_id
  OR NEW.user_id                     IS DISTINCT FROM OLD.user_id
  OR NEW.started_at                  IS DISTINCT FROM OLD.started_at
  OR NEW.started_by                  IS DISTINCT FROM OLD.started_by
  OR NEW.combination_id              IS DISTINCT FROM OLD.combination_id
  OR NEW.migrated_from_assignment_id IS DISTINCT FROM OLD.migrated_from_assignment_id THEN
    RAISE EXCEPTION USING ERRCODE = 'TY028',
      MESSAGE = 'an open trip can only be ended, never edited';
  END IF;
  IF NEW.ended_at IS DISTINCT FROM now() THEN
    RAISE EXCEPTION USING ERRCODE = 'TY028',
      MESSAGE = 'a trip ends at the server''s now, never earlier or later';
  END IF;
  NEW.ended_by := app.current_actor_id();
  RETURN NEW;
END $function$;
