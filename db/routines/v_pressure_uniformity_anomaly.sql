CREATE OR REPLACE VIEW app.v_pressure_uniformity_anomaly WITH (security_invoker = true) AS
SELECT tenant_id,
    inspection_id,
    count(*) AS readings_with_pressure,
    count(DISTINCT pressure_kpa) AS distinct_values,
    count(*) >= 6 AND count(DISTINCT pressure_kpa) = 1 AS suspected_transcription
   FROM app.reading r
  WHERE pressure_kpa IS NOT NULL
  GROUP BY tenant_id, inspection_id;
