CREATE OR REPLACE VIEW app.v_cohort_wear_rate WITH (security_invoker = true) AS
SELECT f.tenant_id,
    p.axle_class,
    p.axle_type,
    avg(w.rate_mm_per_month) AS rate_mm_per_month
   FROM app.fitment f
     JOIN app."position" p ON p.id = f.position_id
     CROSS JOIN LATERAL app.wear_rate_mm_per_month(f.tyre_id) w(rate_mm_per_month, reading_count, span_days, last_read_at)
  WHERE f.removed_at IS NULL AND NOT p.is_spare AND p.axle_type <> 'LIFTING'::app.axle_type AND w.rate_mm_per_month IS NOT NULL
  GROUP BY f.tenant_id, p.axle_class, p.axle_type;
