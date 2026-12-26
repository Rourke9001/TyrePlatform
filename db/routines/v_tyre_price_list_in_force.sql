CREATE OR REPLACE VIEW app.v_tyre_price_list_in_force WITH (security_invoker = true) AS
SELECT DISTINCT ON (p.tenant_id, p.size_id, p.brand_id) p.tenant_id,
    p.size_id,
    s.name AS size_name,
    p.brand_id,
    b.name AS brand_name,
    p.typical_price,
    p.effective_from
   FROM app.tyre_price_list p
     JOIN app.tenant tn ON tn.id = p.tenant_id
     JOIN app.tyre_size s ON s.tenant_id = p.tenant_id AND s.id = p.size_id
     LEFT JOIN app.tyre_brand b ON b.tenant_id = p.tenant_id AND b.id = p.brand_id
  WHERE p.effective_from <= app.tenant_today(tn.timezone)
  ORDER BY p.tenant_id, p.size_id, p.brand_id, p.effective_from DESC;
