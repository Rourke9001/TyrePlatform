CREATE OR REPLACE FUNCTION app.log_retread_return(p_job uuid, p_returned_on date, p_casing_accepted boolean, p_report_reference text, p_retread_cost numeric DEFAULT NULL::numeric, p_post_tread_mm numeric DEFAULT NULL::numeric, p_casing_value numeric DEFAULT NULL::numeric, p_new_pattern_id uuid DEFAULT NULL::uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  job     app.retread_job;
  ty      app.tyre;
  stamp   timestamptz;
  pol     app.threshold_policy;
  thr     numeric;
  cap     int;
  cost    numeric(12,2);
  tread   numeric(4,1);
  cval    numeric(12,2);
  -- No precision here: numeric(12,4) would overflow before the check below could refuse
  -- the rate.
  rate    numeric;
  pt_use  text;
BEGIN
  SELECT * INTO job FROM app.retread_job j
   WHERE j.id = p_job AND j.tenant_id = app.current_tenant_id() AND j.returned_at IS NULL
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = 'no such open retread job in this fleet';
  END IF;
  SELECT * INTO ty FROM app.tyre t
   WHERE t.id = job.tyre_id AND t.tenant_id = app.current_tenant_id() FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such tyre in this fleet';
  END IF;
  IF ty.state <> 'AT_RETREADER' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = format('this tyre is %s; a retread return is logged against a casing at the retreader', ty.state);
  END IF;

  IF p_returned_on IS NULL OR p_returned_on < job.sent_at THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014',
      MESSAGE = format('a casing returns on or after the day it was sent (%s)', job.sent_at);
  END IF;
  stamp := app.tenant_day_instant(p_returned_on);
  IF stamp IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014',
      MESSAGE = 'a casing returns on or before today, never on a future date';
  END IF;
  stamp := app.place_movement(p_returned_on, ARRAY[ty.id]);
  IF p_casing_accepted IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014',
      MESSAGE = 'a return records whether the retreader accepted the casing';
  END IF;
  IF abs(p_casing_value) > 9999999999.99 THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014',
      MESSAGE = 'a casing value is an amount of at most 9999999999.99';
  END IF;
  cval := p_casing_value;

  IF p_casing_accepted THEN
    IF p_retread_cost IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = 'a retread return records what the retread cost';
    END IF;
    IF p_post_tread_mm IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = 'a retread return records the tread the casing came back on';
    END IF;
    IF cval IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = 'a retread return records the casing value the retreader put on it';
    END IF;
    IF p_post_tread_mm <= 0 OR p_post_tread_mm > app.max_tread_mm() THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = format('a retread return records its tread in millimetres, above 0 and at most %s',
                         app.max_tread_mm());
    END IF;
    IF p_retread_cost < 0 OR p_retread_cost > 9999999999.99 THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = 'a retread cost is a non-negative amount of at most 9999999999.99';
    END IF;
    cost  := p_retread_cost;
    tread := p_post_tread_mm;
    IF cval <= 0 THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = 'an accepted casing carries a value above zero; a zero belongs to a rejection (FR-TYR-009)';
    END IF;

    -- One read serves the threshold and the cap, so a policy committed between the two
    -- cannot split them.
    pol := app.threshold_policy_in_force_at(app.current_tenant_id(), NULL, NULL, stamp);
    thr := pol.retread_threshold_mm;
    IF thr IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = format('no removal threshold is configured for this fleet on %s', p_returned_on),
        HINT    = 'this return predates the first fleet-wide threshold policy row and cannot be priced (FR-CFG-051)';
    END IF;
    IF tread <= thr THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = format('post-retread tread must exceed the removal threshold of %s mm', thr);
    END IF;
    rate := app.rand_per_mm(cost, tread, thr);
    IF rate >= 100000000 THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = format('a retread cost of %s over %s mm of usable tread is a rate above what the register carries',
                         cost, tread - thr);
    END IF;
    cap := pol.max_retreads;
    IF cap IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = 'TY015',
        MESSAGE = format('no retread policy is configured for this fleet on %s', p_returned_on),
        HINT    = 'set max_retreads on the fleet-wide threshold policy (FR-CFG-044)';
    END IF;
    IF ty.retread_count >= cap THEN
      RAISE EXCEPTION USING ERRCODE = 'TY015',
        MESSAGE = format('this casing has been retreaded %s time(s), at a cap of %s; at its cap it is a purchase, not a retread candidate',
                         ty.retread_count, cap);
    END IF;
    IF p_new_pattern_id IS NOT NULL THEN
      SELECT p.applies_to INTO pt_use FROM app.tyre_pattern p
       WHERE p.id = p_new_pattern_id AND p.tenant_id = app.current_tenant_id() AND p.active
         AND (p.brand_id IS NULL
              OR EXISTS (SELECT 1 FROM app.tyre_brand b
                          WHERE b.tenant_id = app.current_tenant_id() AND b.id = p.brand_id AND b.active));
      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'TY014',
          MESSAGE = 'that pattern is not in this fleet''s active catalogue; choose another, or ask an administrator to add it';
      END IF;
      IF pt_use NOT IN ('RETREAD', 'BOTH') THEN
        RAISE EXCEPTION USING ERRCODE = 'TY014',
          MESSAGE = 'that pattern is for new tyres only; a retreaded casing comes back on a retread pattern';
      END IF;
    ELSIF NOT EXISTS (SELECT 1 FROM app.tyre_pattern p
                       WHERE p.id = ty.pattern_id AND p.tenant_id = app.current_tenant_id() AND p.active
                         AND p.applies_to IN ('RETREAD', 'BOTH')
                         AND (p.brand_id IS NULL
                              OR EXISTS (SELECT 1 FROM app.tyre_brand b
                                          WHERE b.tenant_id = app.current_tenant_id() AND b.id = p.brand_id
                                            AND b.active))) THEN
      IF EXISTS (SELECT 1 FROM app.tyre_pattern p
                  WHERE p.tenant_id = app.current_tenant_id() AND p.active
                    AND p.applies_to IN ('RETREAD', 'BOTH')
                    AND (p.brand_id IS NULL
                         OR EXISTS (SELECT 1 FROM app.tyre_brand b
                                     WHERE b.tenant_id = app.current_tenant_id() AND b.id = p.brand_id
                                       AND b.active))) THEN
        RAISE EXCEPTION USING ERRCODE = 'TY014',
          MESSAGE = 'choose the retread pattern this casing came back on; the pattern it went out on is not an active retread pattern';
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = 'this fleet has no retread pattern in its catalogue; ask an administrator to add the retreader''s patterns, then log the return';
    END IF;
    UPDATE app.tyre t
       SET retread_count    = t.retread_count + 1,
           status           = 'RETREAD',
           new_tread_mm     = tread,
           pattern_id       = COALESCE(p_new_pattern_id, t.pattern_id),
           rand_per_mm      = rate,
           state            = 'IN_STOCK',
           current_depot_id = NULL,
           last_tread_mm    = CASE WHEN t.last_tread_at IS NULL OR t.last_tread_at < stamp
                                   THEN tread ELSE t.last_tread_mm END,
           last_tread_at    = CASE WHEN t.last_tread_at IS NULL OR t.last_tread_at < stamp
                                   THEN stamp ELSE t.last_tread_at END
     WHERE t.id = ty.id AND t.tenant_id = app.current_tenant_id();
    INSERT INTO app.casing_valuation (tenant_id, tyre_id, value, source,
                                      retread_job_id, effective_from)
    VALUES (app.current_tenant_id(), ty.id, cval, 'RETREADER',
            p_job, p_returned_on);
    INSERT INTO app.tyre_event (tenant_id, tyre_id, type, occurred_at,
                                from_state, to_state, payload)
    VALUES (app.current_tenant_id(), ty.id, 'RETURNED', stamp,
            'AT_RETREADER', 'IN_STOCK',
            jsonb_build_object('retread_job_id', p_job,
                               'retread_count', ty.retread_count + 1,
                               'pattern_id', COALESCE(p_new_pattern_id, ty.pattern_id),
                               'previous_pattern_id', ty.pattern_id));
  ELSE
    IF p_retread_cost IS NOT NULL OR COALESCE(cval, 0) <> 0 THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = 'a rejected casing carries no retread cost and no casing value';
    END IF;
    UPDATE app.tyre t SET state = 'SCRAPPED' WHERE t.id = ty.id AND t.tenant_id = app.current_tenant_id();
    INSERT INTO app.casing_valuation (tenant_id, tyre_id, value, source,
                                      retread_job_id, effective_from)
    VALUES (app.current_tenant_id(), ty.id, 0, 'RETREADER', p_job, p_returned_on);
    INSERT INTO app.tyre_event (tenant_id, tyre_id, type, occurred_at,
                                from_state, to_state, reason, payload)
    VALUES (app.current_tenant_id(), ty.id, 'SCRAPPED', stamp,
            'AT_RETREADER', 'SCRAPPED', 'casing rejected by retreader',
            jsonb_build_object('retread_job_id', p_job));
  END IF;
  UPDATE app.retread_job j
     SET returned_at      = p_returned_on,
         casing_accepted  = p_casing_accepted,
         report_reference = p_report_reference,
         retread_cost     = cost,
         post_tread_mm    = CASE WHEN p_casing_accepted THEN tread END,
         casing_value     = CASE WHEN p_casing_accepted THEN cval ELSE 0 END,
         new_pattern_id   = CASE WHEN p_casing_accepted THEN p_new_pattern_id END
   WHERE j.id = p_job AND j.tenant_id = app.current_tenant_id();
END $function$;
