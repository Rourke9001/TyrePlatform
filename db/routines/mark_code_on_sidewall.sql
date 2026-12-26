CREATE OR REPLACE FUNCTION app.mark_code_on_sidewall(p_tyre uuid, p_receipt uuid, p_marked_on date)
 RETURNS TABLE(tyre_id uuid, display_code text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  tid   uuid := app.current_tenant_id();
  tz    text;
  today date;
  d     date;
  ty    app.tyre;
  stamp timestamptz;
  n     int := 0;
BEGIN
  IF (p_tyre IS NULL) = (p_receipt IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = 'a marking names one tyre or one receipt';
  END IF;
  SELECT t.timezone INTO tz FROM app.tenant t WHERE t.id = tid;
  today := app.tenant_today(tz);

  IF p_tyre IS NOT NULL THEN
    SELECT t.* INTO ty FROM app.tyre t WHERE t.tenant_id = tid AND t.id = p_tyre FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such tyre in this fleet';
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM app.tyre_receipt r WHERE r.tenant_id = tid AND r.id = p_receipt) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such receipt in this fleet';
  END IF;
  d := COALESCE(p_marked_on, today);
  IF d > today THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = 'a marking is dated today or earlier, never in the future';
  END IF;
  IF p_tyre IS NOT NULL THEN
    IF ty.state IN ('SCRAPPED', 'LOST', 'SOLD') THEN
      RAISE EXCEPTION USING ERRCODE = 'TY012',
        MESSAGE = format('%s is %s and has left the fleet, so its code is not marked',
                         ty.display_code, lower(ty.state::text));
    END IF;
    IF NOT ty.brand_pending THEN
      RAISE EXCEPTION USING ERRCODE = 'TY012',
        MESSAGE = format('%s has no code waiting to be marked on its sidewall', ty.display_code);
    END IF;
  END IF;

  -- A row waited on is read and checked again once its lock is free, so a marking made
  -- meanwhile leaves nothing to mark twice.
  FOR ty IN
    SELECT t.* FROM app.tyre t
     WHERE t.tenant_id = tid
       AND (t.id = p_tyre
            OR (p_tyre IS NULL AND t.receipt_id = p_receipt AND t.brand_pending
                AND t.state NOT IN ('SCRAPPED', 'LOST', 'SOLD')))
     ORDER BY t.display_code
       FOR UPDATE
  LOOP
    IF d < ty.received_date THEN
      RAISE EXCEPTION USING ERRCODE = 'TY012',
        MESSAGE = format('%s was received on %s; a marking is dated on or after that day',
                         ty.display_code, ty.received_date);
    END IF;
    stamp := greatest(app.tenant_day_instant(d),
                      (SELECT max(e.occurred_at) FROM app.tyre_event e
                        WHERE e.tenant_id = tid AND e.tyre_id = ty.id AND e.type = 'RECEIVED'));
    INSERT INTO app.tyre_event (tenant_id, tyre_id, type, occurred_at, payload)
    VALUES (tid, ty.id, 'BRANDED', stamp,
            jsonb_build_object('display_code', ty.display_code, 'marked', true));
    UPDATE app.tyre t SET brand_pending = false WHERE t.tenant_id = tid AND t.id = ty.id;
    tyre_id := ty.id; display_code := ty.display_code;
    n := n + 1;
    RETURN NEXT;
  END LOOP;
  IF n = 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = 'this receipt has no tyre whose code is waiting to be marked';
  END IF;
END $function$;

ALTER FUNCTION app.mark_code_on_sidewall OWNER TO app_writer;
REVOKE ALL ON FUNCTION app.mark_code_on_sidewall FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.mark_code_on_sidewall TO app_rw;
