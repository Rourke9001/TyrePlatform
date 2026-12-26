CREATE OR REPLACE FUNCTION app.odometer_import_rows(p_text text)
 RETURNS TABLE(line_no integer, vehicle_id uuid, fleet_number text, reading_date date, odometer_km bigint, outcome text, column_name text, problem text)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  tid constant uuid := app.current_tenant_id();
BEGIN
  RETURN QUERY
  WITH s AS (
    SELECT * FROM app.import_sheet_rows(p_text, ARRAY['odometer_km'])
  ),
  r AS (
    SELECT s.line_no AS ln, s.vehicle_id AS veh, s.fleet_number AS fleet, s.has_odometer AS has_odo,
           s.sheet_date AS day, s.vals[1] AS km_text,
           CASE WHEN s.problem IS NOT NULL THEN s.column_name
                WHEN s.has_odometer AND s.vals[1] <> '' AND s.vals[1] !~ '^[0-9]{1,18}$' THEN 'odometer_km' END AS col,
           CASE WHEN s.problem IS NOT NULL THEN s.problem
                WHEN s.has_odometer AND s.vals[1] <> '' AND s.vals[1] !~ '^[0-9]{1,18}$'
                THEN format('odometer_km %L is not a whole number of kilometres; write digits only', s.vals[1])
           END AS prob
      FROM s
  ),
  g AS (
    SELECT r.veh, r.day, min(r.fleet) AS fleet, min(r.ln) AS first_line, bool_or(r.prob IS NOT NULL) AS has_prob,
           array_agg(DISTINCT r.km_text::bigint ORDER BY r.km_text::bigint)
             FILTER (WHERE r.prob IS NULL AND r.km_text <> '') AS kms
      FROM r
     WHERE r.veh IS NOT NULL AND r.day IS NOT NULL AND r.has_odo
     GROUP BY r.veh, r.day
  ),
  d AS (
    SELECT g.*, (g.kms)[1] AS km,
           CASE WHEN g.has_prob THEN 'REFUSED'
                WHEN g.kms IS NULL THEN 'BLANK'
                WHEN cardinality(g.kms) > 1 THEN 'MULTI'
                WHEN EXISTS (SELECT 1 FROM app.vehicle_odometer_reading o
                              WHERE o.tenant_id = tid AND o.vehicle_id = g.veh AND o.reading_date = g.day
                                AND o.odometer_km = (g.kms)[1]) THEN 'ON_RECORD'
                WHEN EXISTS (SELECT 1 FROM app.vehicle_odometer_reading o
                              WHERE o.tenant_id = tid AND o.vehicle_id = g.veh AND o.reading_date = g.day) THEN 'DAY'
                ELSE 'FIT'
           END AS st
      FROM g
  ),
  v AS (
    SELECT d.veh, d.day, d.km, d.st,
           CASE d.st
             WHEN 'MULTI' THEN
               format('%s on %s has %s different odometers in this file (%s); one sheet gives one reading',
                      d.fleet, to_char(d.day, 'DD Mon YYYY'), cardinality(d.kms),
                      (SELECT string_agg(to_char(k, 'FM9,999,999,999,999,999,990'), ', ' ORDER BY k)
                         FROM unnest(d.kms) k))
             WHEN 'DAY' THEN
               (SELECT format('%s already has %s on record, and this file gives %s km', d.fleet,
                              app.odometer_reading_words(o.odometer_km, o.reading_date, o.source::text),
                              to_char(d.km, 'FM9,999,999,999,999,999,990'))
                  FROM app.vehicle_odometer_reading o
                 WHERE o.tenant_id = tid AND o.vehicle_id = d.veh AND o.reading_date = d.day
                 ORDER BY o.odometer_km DESC, o.source::text LIMIT 1)
             WHEN 'FIT' THEN
               CASE f.clash
                 WHEN 'BELOW' THEN
                   format('%s km on %s is below the reading before it, %s', to_char(d.km, 'FM9,999,999,999,999,999,990'),
                          to_char(d.day, 'DD Mon YYYY'),
                          app.odometer_reading_words(f.other_km, f.other_day, f.other_source, f.other_line))
                 WHEN 'ABOVE' THEN
                   format('%s km on %s is above the reading after it, %s', to_char(d.km, 'FM9,999,999,999,999,999,990'),
                          to_char(d.day, 'DD Mon YYYY'),
                          app.odometer_reading_words(f.other_km, f.other_day, f.other_source, f.other_line))
                 WHEN 'CLIMB' THEN
                   format('%s km on %s climbs %s km in %s from %s; this fleet''s ceiling is %s km a day',
                          to_char(d.km, 'FM9,999,999,999,999,999,990'), to_char(d.day, 'DD Mon YYYY'),
                          to_char(d.km - f.other_km, 'FM9,999,999,999,999,999,990'),
                          CASE WHEN d.day - f.other_day = 1 THEN '1 day' ELSE (d.day - f.other_day) || ' days' END,
                          app.odometer_reading_words(f.other_km, f.other_day, f.other_source, f.other_line),
                          to_char(f.ceiling_km, 'FM9,999,999,999,999,999,990'))
                 WHEN 'NEXT_CLIMB' THEN
                   format('%s km on %s leaves %s km in %s to the reading after it, %s; this fleet''s ceiling is %s km a day',
                          to_char(d.km, 'FM9,999,999,999,999,999,990'), to_char(d.day, 'DD Mon YYYY'),
                          to_char(f.other_km - d.km, 'FM9,999,999,999,999,999,990'),
                          CASE WHEN f.other_day - d.day = 1 THEN '1 day' ELSE (f.other_day - d.day) || ' days' END,
                          app.odometer_reading_words(f.other_km, f.other_day, f.other_source, f.other_line),
                          to_char(f.ceiling_km, 'FM9,999,999,999,999,999,990'))
               END
           END AS msg
      FROM d
      LEFT JOIN LATERAL app.odometer_fit(
             tid, d.veh, d.day, d.km,
             (SELECT COALESCE(jsonb_agg(jsonb_build_object('day', o.day, 'km', o.km, 'line', o.first_line)), '[]')
                FROM d o WHERE o.veh = d.veh AND o.st = 'FIT' AND o.day < d.day)) f ON d.st = 'FIT'
  )
  SELECT r.ln, r.veh, r.fleet, r.day,
         CASE WHEN v.st IN ('ON_RECORD', 'FIT') THEN v.km END,
         CASE WHEN r.prob IS NOT NULL THEN 'REFUSED'
              WHEN r.veh IS NOT NULL AND NOT r.has_odo THEN 'NO_ODOMETER'
              WHEN v.st = 'BLANK' THEN 'BLANK'
              WHEN v.st = 'ON_RECORD' THEN 'ON_RECORD'
              WHEN v.st = 'FIT' AND v.msg IS NULL THEN 'LOAD'
              ELSE 'REFUSED'
         END,
         CASE WHEN r.prob IS NOT NULL THEN r.col
              WHEN v.msg IS NOT NULL AND (v.st <> 'MULTI' OR r.km_text <> '') THEN 'odometer_km' END,
         CASE WHEN r.prob IS NOT NULL THEN r.prob
              WHEN v.msg IS NOT NULL AND (v.st <> 'MULTI' OR r.km_text <> '') THEN v.msg END
    FROM r
    LEFT JOIN v ON v.veh = r.veh AND v.day = r.day AND r.has_odo;
END $function$;

REVOKE ALL ON FUNCTION app.odometer_import_rows FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.odometer_import_rows TO app_rw;
