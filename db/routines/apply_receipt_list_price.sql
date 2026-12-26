CREATE OR REPLACE FUNCTION app.apply_receipt_list_price(p_receipt uuid)
 RETURNS TABLE(priced integer, left_fleet integer)
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  rc  app.tyre_receipt;
  est numeric;
  t   record;
BEGIN
  SELECT * INTO rc FROM app.tyre_receipt r
   WHERE r.id = p_receipt AND r.tenant_id = app.current_tenant_id()
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such receipt in this fleet';
  END IF;
  IF rc.price_state <> 'UNPRICED' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY026',
      MESSAGE = 'only an unpriced receipt takes the list price';
  END IF;
  SELECT e.typical_price INTO est
    FROM app.price_list_estimate(rc.size_id, rc.brand_id, rc.received_date) e;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY026',
      MESSAGE = format('no price list entry for this size and brand was in force on %s, the day these tyres were received; record the invoice price instead',
                       rc.received_date);
  END IF;
  IF est = 'NaN' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY026',
      MESSAGE = format('the price list entry in force for this size and brand on %s is not an amount; correct the price list, or record the invoice price instead',
                       rc.received_date);
  END IF;

  priced := 0;
  left_fleet := 0;
  FOR t IN SELECT x.id, x.display_code, x.state, x.retread_count, x.new_tread_mm, x.rand_per_mm
             FROM app.tyre x
            WHERE x.tenant_id = app.current_tenant_id() AND x.receipt_id = rc.id
            ORDER BY x.display_code
              FOR UPDATE LOOP
    IF t.state IN ('SCRAPPED', 'SOLD', 'LOST') THEN
      left_fleet := left_fleet + 1;
      CONTINUE;
    END IF;
    UPDATE app.tyre
       SET purchase_price = est, cost_source = 'PRICE_LIST_ESTIMATE',
           rand_per_mm = app.costed_rand_per_mm(t.retread_count, t.new_tread_mm, t.rand_per_mm, est,
                                                format('tyre %s', t.display_code))
     WHERE id = t.id AND tenant_id = app.current_tenant_id();
    priced := priced + 1;
  END LOOP;

  UPDATE app.tyre_receipt SET price_state = 'ESTIMATED'
   WHERE id = rc.id AND tenant_id = app.current_tenant_id();
  RETURN NEXT;
END $function$;
