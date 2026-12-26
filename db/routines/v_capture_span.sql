CREATE OR REPLACE VIEW app.v_capture_span WITH (security_invoker = true) AS
SELECT c.tenant_id,
    c.user_id,
    c.vehicle_id,
    c.motive_id AS via_vehicle_id,
    c.span
   FROM app.v_unit_coverage c
UNION ALL
 SELECT ns.tenant_id,
    ns.user_id,
    ns.vehicle_id,
    ns.vehicle_id AS via_vehicle_id,
    ns.span
   FROM app.v_nomination_span ns
  WHERE NOT isempty(ns.span)
UNION ALL
 SELECT ns.tenant_id,
    ns.user_id,
    cm.vehicle_id,
    ns.vehicle_id AS via_vehicle_id,
    ns.span * tstzrange(c.effective_from, c.effective_to, '[)'::text) AS span
   FROM app.v_nomination_span ns
     JOIN app.combination c ON c.tenant_id = ns.tenant_id AND c.motive_vehicle_id = ns.vehicle_id AND tstzrange(c.effective_from, c.effective_to, '[)'::text) && ns.span
     JOIN app.combination_member cm ON cm.tenant_id = c.tenant_id AND cm.combination_id = c.id AND cm.vehicle_id <> c.motive_vehicle_id;
