CREATE OR REPLACE VIEW app.v_wheel_now WITH (security_invoker = true) AS
SELECT f.tenant_id, f.id AS fitment_id, f.vehicle_id, f.position_id, f.tyre_id,
       lr.reading_id, lr.inspection_id, lr.submitted_at, lr.governing_tread_mm, w.severity, w.findings
  FROM app.fitment f
  LEFT JOIN LATERAL (
       SELECT r.id AS reading_id, r.inspection_id, i.submitted_at, r.governing_tread_mm
         FROM app.reading r
         JOIN app.inspection i ON i.tenant_id = r.tenant_id AND i.id = r.inspection_id
        WHERE r.tenant_id = f.tenant_id AND r.tyre_id = f.tyre_id AND r.vehicle_id = f.vehicle_id
          AND r.governing_tread_mm IS NOT NULL
          AND i.state <> 'VOIDED' AND i.submitted_at >= f.fitted_at
        ORDER BY i.submitted_at DESC, i.received_at DESC, i.id, (r.position_id = f.position_id) DESC, r.id
        LIMIT 1) lr ON true
  LEFT JOIN LATERAL (
       SELECT max(er.severity) AS severity,
              COALESCE(jsonb_agg(jsonb_build_object(
                'ruleCode', er.code, 'ruleName', er.name, 'severity', er.severity,
                'closedByHand', EXISTS (
                  SELECT 1 FROM app.exception e
                   WHERE e.tenant_id = er.tenant_id AND e.rule_id = er.id AND e.subject_id = x.tyre_id
                     AND e.inspection_id = lr.inspection_id AND e.closed_because = 'BY_HAND'))
                ORDER BY er.severity DESC, er.code), '[]') AS findings
         FROM app.reading_findings(lr.reading_id) x
         JOIN app.exception_rule er ON er.tenant_id = f.tenant_id AND er.code = x.rule_code AND er.enabled
        WHERE x.position_code_2 IS NULL
           OR app.tyre_holds_position(f.tenant_id, x.tyre_id, f.vehicle_id, x.position_code)
              AND (x.tyre_id_2 IS NULL
                   OR app.tyre_holds_position(f.tenant_id, x.tyre_id_2, f.vehicle_id, x.position_code_2))) w ON true
 WHERE f.removed_at IS NULL;
