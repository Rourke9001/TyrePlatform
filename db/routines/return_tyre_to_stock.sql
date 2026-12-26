CREATE OR REPLACE FUNCTION app.return_tyre_to_stock(p_tyre uuid, p_depot uuid DEFAULT NULL::uuid, p_occurred_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_backdate_reason text DEFAULT NULL::text, p_occurred_on date DEFAULT NULL::date)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  stamp timestamptz;
  ty    app.tyre;
  dep   app.depot;
BEGIN
  SELECT * INTO ty FROM app.tyre t WHERE t.id = p_tyre FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such tyre in this fleet';
  END IF;
  IF p_occurred_at IS NOT NULL AND p_occurred_on IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY014',
      MESSAGE = 'a movement names a day or an instant, not both';
  END IF;
  IF ty.state NOT IN ('REMOVED', 'AT_BREAKDOWN_SUPPLIER') THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012',
      MESSAGE = format('this tyre is %s; only a removed or returned casing is restocked here', ty.state),
      HINT    = 'a casing at the retreader comes back through Log Retread (TYRE-93)';
  END IF;
  IF p_depot IS NOT NULL THEN
    SELECT * INTO dep FROM app.depot d WHERE d.id = p_depot;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014', MESSAGE = 'no such depot in this fleet';
    END IF;
    IF dep.type NOT IN ('DEPOT', 'STORE') OR NOT dep.active THEN
      RAISE EXCEPTION USING ERRCODE = 'TY014',
        MESSAGE = format('%s is not an active depot or store', dep.name);
    END IF;
  END IF;
  IF p_occurred_on IS NULL THEN
    stamp := COALESCE(p_occurred_at, now());
    PERFORM app.fitment_instant_ok(p_tyre, stamp, p_backdate_reason);
  ELSE
    PERFORM app.backdate_reason_ok(p_occurred_on, p_backdate_reason);
    stamp := app.place_movement(p_occurred_on, ARRAY[p_tyre]);
  END IF;
  UPDATE app.tyre t
     SET state = 'IN_STOCK', current_depot_id = COALESCE(p_depot, t.current_depot_id)
   WHERE t.id = p_tyre;
  INSERT INTO app.tyre_event (tenant_id, tyre_id, type, occurred_at,
                              from_state, to_state, reason, payload)
  VALUES (app.current_tenant_id(), p_tyre, 'RETURNED', stamp,
          ty.state, 'IN_STOCK', NULLIF(btrim(COALESCE(p_backdate_reason, '')), ''),
          jsonb_build_object('depot_id', COALESCE(p_depot, ty.current_depot_id)));
END $function$;
