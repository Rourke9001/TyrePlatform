CREATE OR REPLACE FUNCTION app.photo_settings(p_tenant uuid, p_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'app', 'pg_temp'
AS $function$
  SELECT jsonb_build_object(
    'requirement',    COALESCE(app.config_for(p_tenant, 'photo_requirement', p_at), '"optional"'),
    'maxPerPosition', COALESCE(app.config_for(p_tenant, 'photo_max_per_position', p_at), '2'),
    'maxDimensionPx', COALESCE(app.config_for(p_tenant, 'photo_max_dimension_px', p_at), '1600'),
    'jpegQualityPct', COALESCE(app.config_for(p_tenant, 'photo_jpeg_quality_pct', p_at), '70'))
$function$;
