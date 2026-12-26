CREATE OR REPLACE FUNCTION app.tyre_receipt_moves_once()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'app', 'pg_temp'
AS $function$
DECLARE
  priced_as app.cost_source;
BEGIN
  IF OLD.price_state IN ('INVOICED', 'ESTIMATE_KEPT') THEN
    RAISE EXCEPTION USING ERRCODE = 'TY026',
      MESSAGE = 'this receipt''s price is final and does not change';
  END IF;
  IF (OLD.price_state::text, NEW.price_state::text) NOT IN (('UNPRICED', 'ESTIMATED'),
                                                            ('UNPRICED', 'INVOICED'),
                                                            ('ESTIMATED', 'INVOICED'),
                                                            ('ESTIMATED', 'ESTIMATE_KEPT')) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY026',
      MESSAGE = format('a receipt moves from %s to %s only through its own moves',
                       OLD.price_state, NEW.price_state);
  END IF;
  IF NEW.invoice_number IS DISTINCT FROM OLD.invoice_number AND NEW.price_state <> 'INVOICED' THEN
    RAISE EXCEPTION USING ERRCODE = 'TY026',
      MESSAGE = 'an invoice number is recorded with the receipt''s invoice';
  END IF;
  priced_as := CASE NEW.price_state WHEN 'INVOICED' THEN 'INVOICE' ELSE 'PRICE_LIST_ESTIMATE' END;
  IF EXISTS (SELECT 1 FROM app.tyre t
              WHERE t.tenant_id = NEW.tenant_id AND t.receipt_id = NEW.id
                AND t.state NOT IN ('SCRAPPED', 'SOLD', 'LOST')
                AND t.cost_source <> priced_as) THEN
    RAISE EXCEPTION USING ERRCODE = 'TY026',
      MESSAGE = format('a receipt is %s only once every tyre on it still in the fleet carries that price; move it through its own function',
                       NEW.price_state);
  END IF;
  RETURN NEW;
END $function$;
