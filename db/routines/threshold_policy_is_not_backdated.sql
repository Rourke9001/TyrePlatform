CREATE OR REPLACE FUNCTION app.threshold_policy_is_not_backdated()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  IF NEW.effective_from = '-infinity' THEN
    IF EXISTS (SELECT 1 FROM app.threshold_policy p
                WHERE p.tenant_id = NEW.tenant_id
                  AND p.operating_group_id IS NOT DISTINCT FROM NEW.operating_group_id
                  AND p.axle_class IS NOT DISTINCT FROM NEW.axle_class) THEN
      RAISE EXCEPTION USING ERRCODE = 'TY023',
        MESSAGE = 'this scope already has a threshold policy; only its first row may be the -infinity baseline (SRS 5.1, errata E1)';
    END IF;
  ELSIF NEW.effective_from < now() THEN
    RAISE EXCEPTION USING ERRCODE = 'TY023',
      MESSAGE = 'a threshold policy row takes effect when it is written or later, never earlier (FR-CFG-051)';
  END IF;
  RETURN NEW;
END $function$;
