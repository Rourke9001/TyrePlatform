CREATE OR REPLACE FUNCTION app.import_csv_records(p_text text)
 RETURNS TABLE(line_no integer, fields text[], fault text)
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  doc   text := replace(ltrim(COALESCE(p_text, ''), chr(65279)), E'\r\n', E'\n');
  ch    text;
  -- S starts a field, U is unquoted, Q is quoted, E is a quote inside Q, and F is a
  -- fault that is read on to the end of the line.
  st    text := 'S';
  buf   text[] := '{}';
  flds  text[] := '{}';
  ln    int := 1;
  start int := 1;
  flt   text;
BEGIN
  FOR ch IN SELECT s.c FROM string_to_table(doc, NULL) WITH ORDINALITY AS s(c, n) ORDER BY s.n LOOP
    IF ch = E'\n' AND st <> 'Q' THEN
      flds := flds || array_to_string(buf, '');
      IF flt IS NOT NULL OR EXISTS (SELECT 1 FROM unnest(flds) f WHERE f <> '') THEN
        line_no := start; fields := flds; fault := flt;
        RETURN NEXT;
      END IF;
      ln := ln + 1; start := ln; st := 'S'; buf := '{}'; flds := '{}'; flt := NULL;
    ELSIF st = 'F' THEN
      NULL;
    ELSIF st = 'Q' THEN
      IF ch = '"' THEN
        st := 'E';
      ELSE
        IF ch = E'\n' THEN ln := ln + 1; END IF;
        buf := buf || ch;
      END IF;
    ELSIF ch = ',' AND st <> 'Q' THEN
      flds := flds || array_to_string(buf, '');
      buf := '{}'; st := 'S';
    ELSIF st = 'S' AND ch = '"' THEN
      st := 'Q';
    ELSIF st = 'E' AND ch = '"' THEN
      buf := buf || ch; st := 'Q';
    ELSIF st = 'E' THEN
      flt := 'a closing quote is followed by more of the value; put the whole value inside the quotes';
      st := 'F';
    ELSIF ch = '"' THEN
      flt := 'a value that does not start with a quote holds one; quote the whole value and double each quote inside it';
      st := 'F';
    ELSE
      buf := buf || ch; st := 'U';
    END IF;
  END LOOP;
  IF st = 'Q' THEN
    flt := 'a quote opened on this line is never closed, so the rest of the file reads as one value';
  END IF;
  flds := flds || array_to_string(buf, '');
  IF flt IS NOT NULL OR EXISTS (SELECT 1 FROM unnest(flds) f WHERE f <> '') THEN
    line_no := start; fields := flds; fault := flt;
    RETURN NEXT;
  END IF;
END $function$;

REVOKE ALL ON FUNCTION app.import_csv_records FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.import_csv_records TO app_rw;
