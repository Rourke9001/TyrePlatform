CREATE OR REPLACE VIEW app.v_depot_vehicle WITH (security_invoker = true) AS
SELECT v.id,
    v.tenant_id,
    v.fleet_number,
    v.registration,
    v.description,
    v.configuration_id,
    v.body_type,
    v.unit_descriptor,
    v.home_depot_id,
    v.current_odometer,
    v.status,
    v.created_at,
    v.unit_kind,
    v.operating_group_id
   FROM app.vehicle v
     JOIN app.v_actor_depot d ON d.depot_id = v.home_depot_id;
