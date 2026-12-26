CREATE OR REPLACE VIEW app.v_tyre_reading_odometer WITH (security_invoker = true) AS
SELECT r.tenant_id,
    r.tyre_id,
    r.governing_tread_mm,
    i.submitted_at,
    i.odometer
   FROM app.reading r
     JOIN app.inspection i ON i.id = r.inspection_id
  WHERE i.state <> 'VOIDED'::app.inspection_state AND r.governing_tread_mm IS NOT NULL;
