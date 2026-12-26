CREATE OR REPLACE FUNCTION app.catalogue_file_money(p_row jsonb, p_field text, p_label text)
 RETURNS numeric
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  v jsonb := p_row -> p_field;
  s text;
BEGIN
  IF v IS NULL OR jsonb_typeof(v) = 'null' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY024',
      MESSAGE = format('%s: %s is required', p_label, p_field);
  END IF;
  IF jsonb_typeof(v) = 'number' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY024',
      MESSAGE = format('%s: %s is a JSON number; write the amount as a string, such as "1837.50", so nothing reads it as a float', p_label, p_field);
  END IF;
  IF jsonb_typeof(v) <> 'string' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY024',
      MESSAGE = format('%s: %s is written as a JSON string, such as "1837.50"', p_label, p_field);
  END IF;
  s := v #>> '{}';
  IF s ~ '^-' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY024',
      MESSAGE = format('%s: %s %L is negative', p_label, p_field, s);
  END IF;
  IF s ~ '^[0-9]+[.][0-9]{3,}$' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY024',
      MESSAGE = format('%s: %s %L has more than two decimal places; a load never rounds an amount', p_label, p_field, s);
  END IF;
  IF s !~ '^[0-9]+([.][0-9]{1,2})?$' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY024',
      MESSAGE = format('%s: %s %L is not an amount in rand, such as "1837.50"', p_label, p_field, s);
  END IF;
  -- The columns are numeric(12,2). The digits are counted before the cast, which a long
  -- number would overflow.
  IF length(ltrim(split_part(s, '.', 1), '0')) > 10 THEN
    RAISE EXCEPTION USING ERRCODE = 'TY024',
      MESSAGE = format('%s: %s %L is above 9999999999.99, the most an amount can hold', p_label, p_field, s);
  END IF;
  RETURN s::numeric;
END $function$;
