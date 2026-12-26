CREATE OR REPLACE FUNCTION app.keep_receipt_estimate(p_receipt uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  st app.receipt_price_state;
BEGIN
  SELECT r.price_state INTO st FROM app.tyre_receipt r
   WHERE r.id = p_receipt AND r.tenant_id = app.current_tenant_id()
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'TY012', MESSAGE = 'no such receipt in this fleet';
  END IF;
  IF st <> 'ESTIMATED' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY026',
      MESSAGE = 'only a receipt priced from the price list can keep its estimate';
  END IF;
  UPDATE app.tyre_receipt SET price_state = 'ESTIMATE_KEPT'
   WHERE id = p_receipt AND tenant_id = app.current_tenant_id();
END $function$;
