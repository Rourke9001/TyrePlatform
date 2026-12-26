CREATE OR REPLACE FUNCTION app.positions_free_at(p_at timestamp with time zone, p_vehicles uuid[], p_positions uuid[])
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  last_at    timestamptz;
  last_words text;
BEGIN
  SELECT m.at, m.words INTO last_at, last_words
    FROM app.last_movement(ARRAY[]::uuid[], p_vehicles, p_positions, true) m;
  IF last_at > p_at THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = last_words;
  END IF;
END $function$;

REVOKE ALL ON FUNCTION app.positions_free_at FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.positions_free_at TO app_rw;
