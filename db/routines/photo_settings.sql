CREATE OR REPLACE FUNCTION app.photo_settings(p_tenant uuid, p_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'requirement',    app.config_for(p_tenant, 'photo_requirement', p_at),
    'maxPerPosition', app.config_for(p_tenant, 'photo_max_per_position', p_at),
    'maxDimensionPx', app.config_for(p_tenant, 'photo_max_dimension_px', p_at),
    'jpegQualityPct', app.config_for(p_tenant, 'photo_jpeg_quality_pct', p_at))
$function$;
