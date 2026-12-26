CREATE OR REPLACE FUNCTION app.check_measurement_ordinals()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE bad record;
BEGIN
  -- plpgsql parses a statement when it first runs, so a branch that does not run may
  -- name a transition table its trigger does not declare.
  IF TG_OP = 'INSERT' THEN
    FOR bad IN
      SELECT r.id, count(m.*) AS n, min(m.ordinal) AS lo, max(m.ordinal) AS hi
        FROM app.reading r JOIN app.reading_measurement m ON m.reading_id = r.id
       WHERE r.id IN (SELECT DISTINCT reading_id FROM new_rows)
       GROUP BY r.id
      HAVING min(m.ordinal) <> 1 OR max(m.ordinal) <> count(m.*)
    LOOP
      RAISE EXCEPTION 'reading % has non-contiguous measurement ordinals (n=%, lo=%, hi=%)',
        bad.id, bad.n, bad.lo, bad.hi;
    END LOOP;
  ELSIF TG_OP = 'DELETE' THEN
    FOR bad IN
      SELECT r.id, count(m.*) AS n, min(m.ordinal) AS lo, max(m.ordinal) AS hi
        FROM app.reading r JOIN app.reading_measurement m ON m.reading_id = r.id
       WHERE r.id IN (SELECT DISTINCT reading_id FROM old_rows)
       GROUP BY r.id
      HAVING min(m.ordinal) <> 1 OR max(m.ordinal) <> count(m.*)
    LOOP
      RAISE EXCEPTION 'reading % has non-contiguous measurement ordinals (n=%, lo=%, hi=%)',
        bad.id, bad.n, bad.lo, bad.hi;
    END LOOP;
  ELSE
    FOR bad IN
      SELECT r.id, count(m.*) AS n, min(m.ordinal) AS lo, max(m.ordinal) AS hi
        FROM app.reading r JOIN app.reading_measurement m ON m.reading_id = r.id
       WHERE r.id IN (SELECT DISTINCT reading_id FROM new_rows
                      UNION SELECT DISTINCT reading_id FROM old_rows)
       GROUP BY r.id
      HAVING min(m.ordinal) <> 1 OR max(m.ordinal) <> count(m.*)
    LOOP
      RAISE EXCEPTION 'reading % has non-contiguous measurement ordinals (n=%, lo=%, hi=%)',
        bad.id, bad.n, bad.lo, bad.hi;
    END LOOP;
  END IF;
  RETURN NULL;
END $function$;

GRANT EXECUTE ON FUNCTION app.check_measurement_ordinals TO app_rw;
