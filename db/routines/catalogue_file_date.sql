CREATE OR REPLACE FUNCTION app.catalogue_file_date(p_row jsonb, p_field text, p_label text)
 RETURNS date
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  v jsonb := p_row -> p_field;
  s text;
  d date;
BEGIN
  IF v IS NULL OR jsonb_typeof(v) = 'null' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY024',
      MESSAGE = format('%s: %s is required', p_label, p_field);
  END IF;
  IF jsonb_typeof(v) <> 'string' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY024',
      MESSAGE = format('%s: %s is written as a JSON string, such as "2026-11-01"', p_label, p_field);
  END IF;
  s := v #>> '{}';
  IF s !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY024',
      MESSAGE = format('%s: %s %L is not a date written YYYY-MM-DD', p_label, p_field, s);
  END IF;
  -- The pattern accepts 2026-02-30, and the cast refuses it.
  BEGIN
    d := s::date;
  EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN
    RAISE EXCEPTION USING ERRCODE = 'TY024',
      MESSAGE = format('%s: %s %L is not a date written YYYY-MM-DD', p_label, p_field, s);
  END;
  RETURN d;
END $function$;
