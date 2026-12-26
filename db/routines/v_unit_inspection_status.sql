CREATE OR REPLACE VIEW app.v_unit_inspection_status WITH (security_invoker = true) AS
SELECT s.tenant_id,
    s.vehicle_id,
    s.fleet_number,
    s.depot_id,
    s.last_inspected_at,
    s.days_since,
    s.interval_days,
    s.scheduled,
    s.covered,
    s.stale
   FROM app.tenant tn
     CROSS JOIN LATERAL app.unit_inspection_status(app.tenant_today(tn.timezone)) s(tenant_id, vehicle_id, fleet_number, depot_id, last_inspected_at, days_since, interval_days, scheduled, covered, stale)
  WHERE s.tenant_id = tn.id;
