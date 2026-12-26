CREATE OR REPLACE FUNCTION app.removal_forecast_within(p_from date, p_horizon_days integer)
 RETURNS SETOF app.v_removal_forecast
 LANGUAGE sql
 STABLE
AS $function$
  SELECT * FROM app.v_removal_forecast
   WHERE earliest_removal_date IS NOT NULL
     AND earliest_removal_date <= p_from + p_horizon_days
$function$;
