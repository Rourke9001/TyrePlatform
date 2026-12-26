CREATE OR REPLACE VIEW app.v_open_tyre_receipt WITH (security_invoker = true) AS
SELECT rc.tenant_id,
    rc.id AS receipt_id,
    rc.price_state,
    rc.depot_id,
    d.name AS depot_name,
    rc.received_date,
    s.name AS size_name,
    b.name AS brand_name,
    p.name AS pattern_name,
    count(t.id)::integer AS quantity,
    count(t.id) FILTER (WHERE t.state <> ALL (ARRAY['SCRAPPED'::app.tyre_state, 'SOLD'::app.tyre_state, 'LOST'::app.tyre_state]))::integer AS in_fleet,
    COALESCE(array_agg(t.display_code ORDER BY (length(t.display_code)), t.display_code) FILTER (WHERE t.id IS NOT NULL), '{}'::text[]) AS display_codes,
    min(t.purchase_price) AS unit_price,
    rc.created_at
   FROM app.tyre_receipt rc
     JOIN app.tyre_size s ON s.tenant_id = rc.tenant_id AND s.id = rc.size_id
     JOIN app.tyre_pattern p ON p.tenant_id = rc.tenant_id AND p.id = rc.pattern_id
     LEFT JOIN app.tyre_brand b ON b.tenant_id = rc.tenant_id AND b.id = rc.brand_id
     LEFT JOIN app.depot d ON d.tenant_id = rc.tenant_id AND d.id = rc.depot_id
     LEFT JOIN app.tyre t ON t.tenant_id = rc.tenant_id AND t.receipt_id = rc.id
  WHERE rc.price_state = ANY (ARRAY['UNPRICED'::app.receipt_price_state, 'ESTIMATED'::app.receipt_price_state])
  GROUP BY rc.tenant_id, rc.id, d.name, s.name, b.name, p.name;
