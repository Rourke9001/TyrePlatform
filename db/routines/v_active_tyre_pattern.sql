CREATE OR REPLACE VIEW app.v_active_tyre_pattern WITH (security_invoker = true) AS
SELECT p.tenant_id,
    p.id,
    p.brand_id,
    p.name,
    p.applies_to,
    p.platform_catalogue_id
   FROM app.tyre_pattern p
     LEFT JOIN app.tyre_brand b ON b.tenant_id = p.tenant_id AND b.id = p.brand_id
  WHERE p.active AND (p.brand_id IS NULL OR b.active);
