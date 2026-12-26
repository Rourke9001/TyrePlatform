CREATE OR REPLACE FUNCTION app.newer_tread(p_held_mm numeric, p_held_at timestamp with time zone, p_mm numeric, p_at timestamp with time zone)
 RETURNS TABLE(mm numeric, at timestamp with time zone)
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT CASE WHEN n.newer THEN p_mm ELSE p_held_mm END, CASE WHEN n.newer THEN p_at ELSE p_held_at END
    FROM (SELECT p_held_at IS NULL OR p_held_at < p_at AS newer) n
$function$;
