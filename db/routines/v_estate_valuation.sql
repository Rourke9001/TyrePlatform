CREATE OR REPLACE VIEW app.v_estate_valuation WITH (security_invoker = true) AS
SELECT tenant_id,
    level,
    key_name,
    location_class,
    tyre_count,
    actual_count,
    estimated_count,
    unvalued_count,
    casing_unvalued_count,
    tread_value,
    casing_value,
    total_value,
    casing_actual_count,
    casing_estimated_count,
    casing_audit_count
   FROM app.estate_valuation((now() AT TIME ZONE 'UTC'::text)::date) e;
