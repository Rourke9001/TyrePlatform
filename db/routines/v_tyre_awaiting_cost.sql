CREATE OR REPLACE VIEW app.v_tyre_awaiting_cost WITH (security_invoker = true) AS
SELECT t.tenant_id,
    t.id AS tyre_id,
    t.display_code,
    t.received_date,
    t.state,
    t.cost_source,
    sz.name AS size_name,
    b.name AS brand_name
   FROM app.tyre t
     LEFT JOIN app.tyre_size sz ON sz.id = t.size_id
     LEFT JOIN app.tyre_brand b ON b.id = t.brand_id
  WHERE t.purchase_price IS NULL AND (t.state <> ALL (ARRAY['SCRAPPED'::app.tyre_state, 'LOST'::app.tyre_state, 'SOLD'::app.tyre_state]));
