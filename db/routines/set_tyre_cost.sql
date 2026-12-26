CREATE OR REPLACE FUNCTION app.set_tyre_cost(p_tyre uuid, p_price numeric, p_source app.cost_source)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  cur      numeric;
  st       app.tyre_state;
  retreads int;
  tread    numeric;
  rate     numeric;
  rcpt     uuid;
  price numeric(12,2);
BEGIN
  SELECT t.purchase_price, t.state, t.retread_count, t.new_tread_mm, t.rand_per_mm, t.receipt_id
    INTO cur, st, retreads, tread, rate, rcpt
    FROM app.tyre t
   WHERE t.id = p_tyre AND t.tenant_id = app.current_tenant_id()
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such tyre in this fleet';
  END IF;
  IF rcpt IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY013',
      MESSAGE = 'this tyre was received on a receipt, so its price is recorded on the receipt for the whole set; open the receipt to record it';
  END IF;
  IF st IN ('SCRAPPED','SOLD','LOST') THEN
    RAISE EXCEPTION USING ERRCODE = 'TY013',
      MESSAGE = format('this tyre is %s and has left the fleet; its cost cannot be recorded now', st);
  END IF;
  IF cur IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'TY013',
      MESSAGE = 'this tyre''s cost is already recorded',
      HINT    = 'a correction is a decision this surface does not take; raise it against TYRE-48';
  END IF;
  IF p_price IS NULL OR p_price < 0 OR p_price = 'NaN' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY013', MESSAGE = 'a cost is a non-negative amount';
  END IF;
  IF p_source = 'UNKNOWN' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY013',
      MESSAGE = 'a purchase price needs a known cost source; choose invoice or price list estimate';
  END IF;
  price := p_price;
  rate := app.costed_rand_per_mm(retreads, tread, rate, price, 'this tyre');
  UPDATE app.tyre
     SET purchase_price = price, cost_source = p_source, rand_per_mm = rate
   WHERE id = p_tyre AND tenant_id = app.current_tenant_id();
END $function$;
