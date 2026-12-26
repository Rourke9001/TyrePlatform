CREATE OR REPLACE VIEW app.v_unit_tyres_fitted WITH (security_invoker = true) AS
SELECT v.tenant_id,
    v.id AS vehicle_id,
    count(p.id) AS positions_expected,
    count(f.id) AS tyres_fitted,
    app.pct_fitted(count(f.id), count(p.id)) AS pct_fitted
   FROM app.vehicle v
     LEFT JOIN app."position" p ON p.configuration_id = v.configuration_id
     LEFT JOIN app.fitment f ON f.position_id = p.id AND f.vehicle_id = v.id AND f.removed_at IS NULL
  WHERE v.status <> ALL (ARRAY['INACTIVE'::app.vehicle_status, 'DISPOSED'::app.vehicle_status])
  GROUP BY v.tenant_id, v.id;
