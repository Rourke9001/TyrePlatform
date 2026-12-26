CREATE OR REPLACE FUNCTION app.task_driver_at(p_task uuid, p_at timestamp with time zone)
 RETURNS uuid
 LANGUAGE sql
 STABLE
AS $function$
  SELECT r.user_id FROM app.task_responsibility_at(p_task, p_at) r
$function$;
