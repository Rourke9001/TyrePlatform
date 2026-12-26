CREATE OR REPLACE VIEW app.v_depot_tyre WITH (security_invoker = true) AS
SELECT DISTINCT t.id,
    t.tenant_id,
    t.display_code,
    t.size_id,
    t.brand_id,
    t.pattern_id,
    t.status,
    t.retread_count,
    t.purchase_date,
    t.purchase_price,
    t.new_tread_mm,
    t.rand_per_mm,
    t.casing_value,
    t.state,
    t.current_depot_id,
    t.last_tread_mm,
    t.last_tread_at,
    t.created_at,
    t.brand_pending,
    t.cost_source,
    t.received_date
   FROM app.tyre t
     LEFT JOIN app.fitment f ON f.tyre_id = t.id AND f.removed_at IS NULL
     LEFT JOIN app.vehicle v ON v.id = f.vehicle_id
  WHERE (t.current_depot_id IN ( SELECT v_actor_depot.depot_id
           FROM app.v_actor_depot)) OR (v.home_depot_id IN ( SELECT v_actor_depot.depot_id
           FROM app.v_actor_depot));
