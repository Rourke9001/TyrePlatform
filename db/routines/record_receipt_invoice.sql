CREATE OR REPLACE FUNCTION app.record_receipt_invoice(p_receipt uuid, p_price numeric, p_invoice_number text DEFAULT NULL::text, p_invoice_date date DEFAULT NULL::date)
 RETURNS TABLE(priced integer, left_fleet integer)
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  st    app.receipt_price_state;
  tz    text;
  price numeric(12,2);
  t     record;
BEGIN
  SELECT r.price_state INTO st FROM app.tyre_receipt r
   WHERE r.id = p_receipt AND r.tenant_id = app.current_tenant_id()
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such receipt in this fleet';
  END IF;
  IF st IN ('INVOICED', 'ESTIMATE_KEPT') THEN
    RAISE EXCEPTION USING ERRCODE = 'TY026',
      MESSAGE = 'this receipt''s price is final and does not change';
  END IF;
  IF p_price IS NULL OR p_price < 0 OR p_price = 'NaN' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY026', MESSAGE = 'an invoice price is a non-negative amount';
  END IF;
  SELECT tn.timezone INTO tz FROM app.tenant tn WHERE tn.id = app.current_tenant_id();
  IF p_invoice_date > app.tenant_today(tz) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY026',
      MESSAGE = 'an invoice is dated today or earlier, never in the future';
  END IF;
  price := p_price;

  priced := 0;
  left_fleet := 0;
  FOR t IN SELECT x.id, x.display_code, x.state, x.retread_count, x.new_tread_mm, x.rand_per_mm
             FROM app.tyre x
            WHERE x.tenant_id = app.current_tenant_id() AND x.receipt_id = p_receipt
            ORDER BY x.display_code
              FOR UPDATE LOOP
    IF t.state IN ('SCRAPPED', 'SOLD', 'LOST') THEN
      left_fleet := left_fleet + 1;
      CONTINUE;
    END IF;
    UPDATE app.tyre
       SET purchase_price = price, cost_source = 'INVOICE',
           rand_per_mm = app.costed_rand_per_mm(t.retread_count, t.new_tread_mm, t.rand_per_mm, price,
                                                format('tyre %s', t.display_code)),
           purchase_date = COALESCE(p_invoice_date, purchase_date)
     WHERE id = t.id AND tenant_id = app.current_tenant_id();
    priced := priced + 1;
  END LOOP;

  UPDATE app.tyre_receipt
     SET price_state = 'INVOICED',
         invoice_number = NULLIF(btrim(COALESCE(p_invoice_number, '')), '')
   WHERE id = p_receipt AND tenant_id = app.current_tenant_id();
  RETURN NEXT;
END $function$;
