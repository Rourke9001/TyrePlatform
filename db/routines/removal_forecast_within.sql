CREATE OR REPLACE FUNCTION app.removal_forecast_within(p_from date, p_horizon_days integer, p_include_spares boolean DEFAULT true, p_include_due boolean DEFAULT true)
 RETURNS SETOF app.v_removal_forecast
 LANGUAGE sql
 STABLE
AS $function$
  SELECT * FROM app.v_removal_forecast
   WHERE earliest_removal_date - p_from <= p_horizon_days
     AND (p_include_spares OR NOT is_spare)
     AND (p_include_due OR forecast_status = 'FORECAST')
$function$;
