CREATE OR REPLACE FUNCTION app.retread_job_returns_once()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
BEGIN
  IF OLD.returned_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY036',
      MESSAGE = 'a returned retread job cannot be changed',
      HINT    = 'a retread job is final once its return is logged (rule 3, U275)';
  END IF;
  -- The whole row is compared, so a column added later is frozen by default.
  IF (to_jsonb(NEW) - 'returned_at' - 'casing_accepted' - 'report_reference' - 'retread_cost'
                    - 'post_tread_mm' - 'casing_value' - 'new_pattern_id' - 'turnaround_days'
                    - 'updated_at' - 'updated_by')
     IS DISTINCT FROM
     (to_jsonb(OLD) - 'returned_at' - 'casing_accepted' - 'report_reference' - 'retread_cost'
                    - 'post_tread_mm' - 'casing_value' - 'new_pattern_id' - 'turnaround_days'
                    - 'updated_at' - 'updated_by') THEN
    RAISE EXCEPTION USING ERRCODE = 'TY036',
      MESSAGE = 'an open retread job''s dispatch cannot be changed',
      HINT    = 'an open job changes only in its return''s columns (rule 3, U276)';
  END IF;
  IF NEW.returned_at IS NOT NULL AND (
       NOT EXISTS (
         SELECT 1 FROM app.tyre_event e
          WHERE e.tenant_id = OLD.tenant_id AND e.tyre_id = OLD.tyre_id
            AND e.type::text = CASE WHEN NEW.casing_accepted THEN 'RETURNED' ELSE 'SCRAPPED' END
            AND e.payload ->> 'retread_job_id' = OLD.id::text
            AND e.recorded_at = transaction_timestamp())
       OR EXISTS (
         SELECT 1 FROM app.tyre t
          WHERE t.tenant_id = OLD.tenant_id AND t.id = OLD.tyre_id AND t.state = 'AT_RETREADER')
       OR NOT EXISTS (
         SELECT 1 FROM app.casing_valuation cv
          WHERE cv.tenant_id = OLD.tenant_id AND cv.tyre_id = OLD.tyre_id
            AND cv.retread_job_id = OLD.id)) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY036',
      MESSAGE = 'a retread job is returned only with its return''s event, tyre move and casing valuation',
      HINT    = 'log the return through app.log_retread_return (FR-FIT-021)';
  END IF;
  RETURN NEW;
END $function$;

REVOKE ALL ON FUNCTION app.retread_job_returns_once FROM PUBLIC;
