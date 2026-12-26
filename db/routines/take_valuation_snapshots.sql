CREATE OR REPLACE FUNCTION app.take_valuation_snapshots(p_as_at date)
 RETURNS integer
 LANGUAGE sql
AS $function$
  SELECT app.reconcile_valuation_snapshots(app.current_tenant_id(), p_as_at, NULL, 'ALWAYS')
$function$;
