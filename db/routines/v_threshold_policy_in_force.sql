CREATE OR REPLACE VIEW app.v_threshold_policy_in_force WITH (security_invoker = true) AS
SELECT DISTINCT ON (p.tenant_id, p.operating_group_id, p.axle_class) p.tenant_id,
    p.operating_group_id,
    g.name AS operating_group_name,
    p.axle_class,
    p.retread_threshold_mm,
    p.warning_threshold_mm,
    p.max_retreads,
    p.retreads_permitted,
    p.effective_from
   FROM app.threshold_policy p
     LEFT JOIN app.operating_group g ON g.tenant_id = p.tenant_id AND g.id = p.operating_group_id
  WHERE p.effective_from <= now()
  ORDER BY p.tenant_id, p.operating_group_id, p.axle_class, p.effective_from DESC;
