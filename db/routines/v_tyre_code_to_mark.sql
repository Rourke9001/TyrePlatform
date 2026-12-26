CREATE OR REPLACE VIEW app.v_tyre_code_to_mark WITH (security_invoker = true) AS
SELECT tenant_id,
    id AS tyre_id,
    display_code,
    receipt_id,
    received_date,
    state
   FROM app.tyre t
  WHERE brand_pending AND (state <> ALL (ARRAY['SCRAPPED'::app.tyre_state, 'LOST'::app.tyre_state, 'SOLD'::app.tyre_state]));
