CREATE OR REPLACE FUNCTION app.catalogue_file_text(p_row jsonb, p_field text, p_label text, p_required boolean)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  v jsonb := p_row -> p_field;
  s text;
  pad constant text := '[[:space:]' || chr(160) || chr(8199) || chr(8239) || chr(8203) || chr(8288) || chr(65279) || ']';
BEGIN
  IF v IS NULL OR jsonb_typeof(v) = 'null' THEN
    IF p_required THEN
      RAISE EXCEPTION USING ERRCODE = 'TY024',
        MESSAGE = format('%s: %s is required', p_label, p_field);
    END IF;
    RETURN NULL;
  END IF;
  IF jsonb_typeof(v) <> 'string' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY024',
      MESSAGE = format('%s: %s is written as a JSON string', p_label, p_field);
  END IF;
  s := v #>> '{}';
  IF s = '' OR s ~ ('^' || pad) OR s ~ (pad || '$') THEN
    RAISE EXCEPTION USING ERRCODE = 'TY024',
      MESSAGE = format('%s: %s %L is empty or begins or ends with white space', p_label, p_field, s);
  END IF;
  RETURN s;
END $function$;
