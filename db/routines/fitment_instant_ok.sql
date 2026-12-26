CREATE OR REPLACE FUNCTION app.fitment_instant_ok(p_tyre uuid, p_at timestamp with time zone, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  last_at    timestamptz;
  last_words text;
BEGIN
  IF p_at IS NULL OR p_at > now() THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = 'a fitment movement is recorded as at now or earlier, never in the future';
  END IF;
  SELECT m.at, m.words INTO last_at, last_words
    FROM app.last_movement(ARRAY[p_tyre], ARRAY[]::uuid[], ARRAY[]::uuid[], true) m;
  IF last_at > p_at THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = last_words;
  END IF;
  IF p_at < now() - interval '24 hours'
     AND NULLIF(btrim(COALESCE(p_reason, '')), '') IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014',
      MESSAGE = 'a movement backdated more than 24 hours records why',
      HINT    = 'give the reason the workshop recorded it late (FR-FIT-016)';
  END IF;
END $function$;
