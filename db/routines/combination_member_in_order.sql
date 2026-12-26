CREATE OR REPLACE FUNCTION app.combination_member_in_order()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE unit text; other text; starts timestamptz; ended timestamptz; left_at timestamptz;
BEGIN
  SELECT c.effective_from, c.effective_to INTO starts, ended FROM app.combination c WHERE c.id = NEW.combination_id;
  IF ended IS NOT NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = 'TY017',
      MESSAGE = 'an ended rig''s members are never changed';
  END IF;
  SELECT v.fleet_number, mv.fleet_number, c.effective_to INTO unit, other, left_at
    FROM app.combination_member cm
    JOIN app.combination c  ON c.id = cm.combination_id
    JOIN app.vehicle v      ON v.id = cm.vehicle_id
    JOIN app.vehicle mv     ON mv.id = c.motive_vehicle_id
   WHERE cm.vehicle_id = NEW.vehicle_id
     AND c.id <> NEW.combination_id
     AND (c.effective_to IS NULL OR c.effective_to > starts)
   ORDER BY c.effective_to IS NULL DESC, c.effective_to DESC
   LIMIT 1;
  IF FOUND AND left_at IS NULL THEN
    RAISE EXCEPTION USING
      ERRCODE = 'TY017',
      MESSAGE = format('%s is in the rig headed by %s; end that rig first', unit, other);
  ELSIF FOUND THEN
    RAISE EXCEPTION USING
      ERRCODE = 'TY017',
      MESSAGE = format('%s left the rig headed by %s on %s; this rig cannot start before that',
                       unit, other, app.tenant_ts_text(left_at));
  END IF;
  RETURN NEW;
END $function$;
