CREATE OR REPLACE VIEW app.v_tyre_register WITH (security_invoker = true) AS
SELECT t.tenant_id,
    t.id AS tyre_id,
    t.display_code,
    t.state,
    app.disposals_allowed(t.state) AS disposals,
    t.status,
    t.retread_count,
    s.name AS size_name,
    b.name AS brand_name,
    p.name AS pattern_name,
    t.received_date,
    aw.tyre_id IS NOT NULL AS awaiting_cost,
    m.tyre_id IS NOT NULL AS code_to_mark,
    t.purchase_price,
    t.rand_per_mm,
    tv.casing_value,
    t.cost_source,
        CASE
            WHEN (EXISTS ( SELECT 1
               FROM app.retread_job j
              WHERE j.tyre_id = t.id AND j.returned_at IS NOT NULL AND j.casing_accepted)) THEN 'RETREAD_COST'::text
            ELSE t.cost_source::text
        END AS rate_basis,
    tv.casing_basis,
    t.receipt_id,
    d.id AS depot_id,
    d.name AS depot_name
   FROM app.tyre t
     LEFT JOIN app.tyre_size s ON s.id = t.size_id
     LEFT JOIN app.tyre_brand b ON b.id = t.brand_id
     LEFT JOIN app.tyre_pattern p ON p.id = t.pattern_id
     LEFT JOIN app.v_tyre_awaiting_cost aw ON aw.tyre_id = t.id
     LEFT JOIN app.v_tyre_code_to_mark m ON m.tyre_id = t.id
     LEFT JOIN app.v_tyre_valuation tv ON tv.tyre_id = t.id
     LEFT JOIN app.depot d ON d.id = t.current_depot_id AND (t.state <> ALL (ARRAY['FITTED'::app.tyre_state, 'SCRAPPED'::app.tyre_state, 'SOLD'::app.tyre_state, 'LOST'::app.tyre_state])) AND (t.state <> 'IN_STOCK'::app.tyre_state OR (d.type = ANY (ARRAY['DEPOT'::app.depot_type, 'STORE'::app.depot_type])));
