CREATE OR REPLACE VIEW app.v_unit_coverage WITH (security_invoker = true) AS
SELECT t.tenant_id,
    t.vehicle_id,
    t.id AS trip_id,
    t.user_id,
    t.vehicle_id AS motive_id,
    tstzrange(t.started_at, t.ended_at, '[)'::text) AS span
   FROM app.trip t
  WHERE NOT isempty(tstzrange(t.started_at, t.ended_at, '[)'::text))
UNION ALL
 SELECT cm.tenant_id,
    cm.vehicle_id,
    t.id AS trip_id,
    t.user_id,
    c.motive_vehicle_id AS motive_id,
    tstzrange(t.started_at, t.ended_at, '[)'::text) * tstzrange(c.effective_from, c.effective_to, '[)'::text) AS span
   FROM app.combination_member cm
     JOIN app.combination c ON c.tenant_id = cm.tenant_id AND c.id = cm.combination_id AND cm.vehicle_id <> c.motive_vehicle_id
     JOIN app.trip t ON t.tenant_id = c.tenant_id AND t.vehicle_id = c.motive_vehicle_id AND tstzrange(t.started_at, t.ended_at, '[)'::text) && tstzrange(c.effective_from, c.effective_to, '[)'::text);

GRANT SELECT ON app.v_unit_coverage TO app_writer;
